import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { ChatDetailDto, ChatSummaryDto } from '@agent-workspace/shared';
import { buildTurnUsage } from '@agent-workspace/shared';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../app.module.js';
import { configureApp } from '../app.setup.js';
import { DatabaseService } from '../database/database.service.js';
import { chats, messages, sandboxes, turns } from '../database/schema.js';

describe('Chats & Health HTTP + PostgreSQL integration', () => {
  let app: INestApplication;
  let database: DatabaseService;
  let baseUrl = '';
  const createdChatIds = new Set<string>();

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address() as { port: number };
    baseUrl = `http://127.0.0.1:${address.port}/api`;
    database = app.get(DatabaseService);
  });

  afterEach(async () => {
    for (const chatId of createdChatIds) {
      await database.db.delete(chats).where(eq(chats.id, chatId));
    }
    createdChatIds.clear();
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('GET /api/health confirms PostgreSQL connectivity', async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      status: string;
      postgres: boolean;
      redis: boolean | null;
      timestamp: string;
    };
    expect(body.status).toBe('ok');
    expect(body.postgres).toBe(true);
    expect(body.redis).toBe(true);
    expect(typeof body.timestamp).toBe('string');
  });

  it('supports full Chats CRUD and rejects invalid payloads', async () => {
    const createRes = await fetch(`${baseUrl}/chats`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Integration Chat',
        defaultHarness: 'opencode',
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as ChatSummaryDto;
    createdChatIds.add(created.id);

    expect(created.title).toBe('Integration Chat');
    expect(created.defaultHarness).toBe('opencode');
    expect(created.defaultModel).toBe('anthropic/claude-sonnet-5-5');
    expect(created.totalCostUsd).toBe(0);

    const listRes = await fetch(`${baseUrl}/chats`);
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as ChatSummaryDto[];
    expect(list.some((item) => item.id === created.id)).toBe(true);

    const patchRes = await fetch(`${baseUrl}/chats/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Renamed Chat',
        defaultHarness: 'claude-code',
      }),
    });
    expect(patchRes.status).toBe(200);
    const updated = (await patchRes.json()) as ChatSummaryDto;
    expect(updated.title).toBe('Renamed Chat');
    expect(updated.defaultHarness).toBe('claude-code');
    expect(updated.defaultModel).toBe('claude-sonnet-5-5');

    const invalidModelRes = await fetch(`${baseUrl}/chats/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ defaultModel: 'nonexistent-model' }),
    });
    expect(invalidModelRes.status).toBe(400);

    const invalidUuidRes = await fetch(`${baseUrl}/chats/not-a-uuid`);
    expect(invalidUuidRes.status).toBe(400);

    const delRes = await fetch(`${baseUrl}/chats/${created.id}`, {
      method: 'DELETE',
    });
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ deleted: true, id: created.id });
    createdChatIds.delete(created.id);

    const afterDeleteRes = await fetch(`${baseUrl}/chats/${created.id}`);
    expect(afterDeleteRes.status).toBe(404);
  });

  it('enforces single-active-turn partial unique index and ON DELETE CASCADE', async () => {
    const createRes = await fetch(`${baseUrl}/chats`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Relational Constraint Test' }),
    });
    const chat = (await createRes.json()) as ChatSummaryDto;
    createdChatIds.add(chat.id);

    await database.db.insert(sandboxes).values({
      chatId: chat.id,
      status: 'ready',
      previewPort: 49200,
    });

    const usage = buildTurnUsage({
      model: 'claude-sonnet-5-5',
      inputTokens: 1_000,
      outputTokens: 500,
    });

    const [activeTurn] = await database.db
      .insert(turns)
      .values({
        chatId: chat.id,
        harness: 'claude-code',
        model: 'claude-sonnet-5-5',
        status: 'RUNNING',
        activeStreamId: 'stream-1',
      })
      .returning();

    expect(activeTurn).toBeDefined();

    // Concurrent second active turn must fail atomically at PostgreSQL level
    await expect(
      database.db.insert(turns).values({
        chatId: chat.id,
        harness: 'claude-code',
        model: 'claude-sonnet-5-5',
        status: 'STARTING_SANDBOX',
      }),
    ).rejects.toThrow();

    // Finish first turn, then insert a completed historical turn
    const startedAt = new Date('2026-01-01T00:00:00.000Z');
    const endedAt = new Date('2026-01-01T00:00:18.000Z');
    await database.db
      .update(turns)
      .set({
        status: 'COMPLETED',
        startedAt,
        endedAt,
        pausedDurationMs: 3_000,
        usageJson: usage,
      })
      .where(eq(turns.id, activeTurn!.id));

    const [secondTurn] = await database.db
      .insert(turns)
      .values({
        chatId: chat.id,
        harness: 'claude-code',
        model: 'claude-sonnet-5-5',
        status: 'RUNNING',
        startedAt: new Date('2026-01-01T00:01:00.000Z'),
      })
      .returning();

    await database.db.insert(messages).values({
      id: `msg-${chat.id}`,
      chatId: chat.id,
      turnId: activeTurn!.id,
      role: 'assistant',
      partsJson: [{ type: 'text', text: 'Hello' }],
    });

    const detailRes = await fetch(`${baseUrl}/chats/${chat.id}`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as ChatDetailDto;

    expect(detail.chat.sandboxStatus).toBe('ready');
    expect(detail.chat.totalCostUsd).toBe(usage.costUsd);
    expect(detail.activeTurn?.id).toBe(secondTurn?.id);
    expect(detail.activeTurn?.activeDurationMs).toBeNull();
    expect(detail.messages).toHaveLength(1);

    const delRes = await fetch(`${baseUrl}/chats/${chat.id}`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);
    createdChatIds.delete(chat.id);

    const remainingTurns = await database.db
      .select()
      .from(turns)
      .where(eq(turns.chatId, chat.id));
    const remainingSandboxes = await database.db
      .select()
      .from(sandboxes)
      .where(eq(sandboxes.chatId, chat.id));
    const remainingMessages = await database.db
      .select()
      .from(messages)
      .where(eq(messages.chatId, chat.id));

    expect(remainingTurns).toHaveLength(0);
    expect(remainingSandboxes).toHaveLength(0);
    expect(remainingMessages).toHaveLength(0);
  });
});
