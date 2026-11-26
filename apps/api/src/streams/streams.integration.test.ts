import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { ChatSummaryDto } from '@agent-workspace/shared';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../app.module.js';
import { configureApp } from '../app.setup.js';
import { DatabaseService } from '../database/database.service.js';
import { chats, turns } from '../database/schema.js';
import { RedisService } from './redis.service.js';
import { StreamsService } from './streams.service.js';

describe('Streams HTTP + Redis resumable stream integration', () => {
  let app: INestApplication;
  let database: DatabaseService;
  let redisService: RedisService;
  let streamsService: StreamsService;
  let baseUrl = '';
  const createdChatIds = new Set<string>();

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address() as { port: number };
    baseUrl = `http://127.0.0.1:${address.port}/api`;
    database = app.get(DatabaseService);
    redisService = app.get(RedisService);
    streamsService = app.get(StreamsService);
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

  it('reports both postgres and redis healthy in GET /api/health', async () => {
    expect(await redisService.ping()).toBe(true);

    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      status: string;
      postgres: boolean;
      redis: boolean | null;
    };
    expect(body).toMatchObject({
      status: 'ok',
      postgres: true,
      redis: true,
    });
  });

  it('returns 404 for unknown chat and 204 when no streamable turn exists', async () => {
    const missing = await fetch(`${baseUrl}/chats/${randomUUID()}/stream`);
    expect(missing.status).toBe(404);

    const createRes = await fetch(`${baseUrl}/chats`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Idle Stream Check' }),
    });
    const chat = (await createRes.json()) as ChatSummaryDto;
    createdChatIds.add(chat.id);

    const idleRes = await fetch(`${baseUrl}/chats/${chat.id}/stream`);
    expect(idleRes.status).toBe(204);

    // WAITING_FOR_USER turn must also return 204 instead of opening an active stream
    await database.db.insert(turns).values({
      chatId: chat.id,
      harness: 'claude-code',
      model: 'claude-sonnet-5-5',
      status: 'WAITING_FOR_USER',
      activeStreamId: `stream-${randomUUID()}`,
    });

    const pausedRes = await fetch(`${baseUrl}/chats/${chat.id}/stream`);
    expect(pausedRes.status).toBe(204);
  });

  it('resumes an active mid-flight stream cleanly after initial consumer disconnect', async () => {
    const createRes = await fetch(`${baseUrl}/chats`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Resume Mid Stream Test' }),
    });
    const chat = (await createRes.json()) as ChatSummaryDto;
    createdChatIds.add(chat.id);

    const streamId = `test-stream-${randomUUID()}`;
    await database.db.insert(turns).values({
      chatId: chat.id,
      harness: 'claude-code',
      model: 'claude-sonnet-5-5',
      status: 'RUNNING',
      activeStreamId: streamId,
    });

    let producerController!: ReadableStreamDefaultController<string>;
    const initialStream = await streamsService.createStream(
      streamId,
      () =>
        new ReadableStream<string>({
          start(controller) {
            producerController = controller;
          },
        }),
    );

    expect(initialStream).not.toBeNull();
    expect(await streamsService.hasStream(streamId)).toBe(true);

    // Consumer #1 receives initial events then simulates browser F5 reload disconnect
    producerController.enqueue('data: {"type":"start"}\n\n');
    producerController.enqueue('data: {"type":"text-delta","delta":"Alpha "}\n\n');

    const consumer1 = initialStream!.getReader();
    const first = await consumer1.read();
    const second = await consumer1.read();
    expect(first.value).toContain('"start"');
    expect(second.value).toContain('"Alpha "');
    await consumer1.cancel();

    // Consumer #2 reconnects via GET /api/chats/:chatId/stream
    const reconnectFetch = fetch(`${baseUrl}/chats/${chat.id}/stream`);
    await new Promise((resolve) => setTimeout(resolve, 60));

    // Producer continues streaming and finishes
    producerController.enqueue('data: {"type":"text-delta","delta":"Beta"}\n\n');
    producerController.enqueue('data: {"type":"finish"}\n\n');
    producerController.close();

    const reconnectRes = await reconnectFetch;
    expect(reconnectRes.status).toBe(200);
    expect(reconnectRes.headers.get('content-type')).toBe(
      'text/event-stream; charset=utf-8',
    );
    const replayedBody = await reconnectRes.text();
    expect(replayedBody).toContain('"Alpha "');
    expect(replayedBody).toContain('"Beta"');
    expect(replayedBody).toContain('"finish"');

    // Wait briefly for sentinel DONE write, then verify subsequent GET returns 204
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(await streamsService.hasStream(streamId)).toBe('DONE');
    const afterDoneRes = await fetch(`${baseUrl}/chats/${chat.id}/stream`);
    expect(afterDoneRes.status).toBe(204);

    // Clean up ephemeral Redis stream keys created by test
    const keys = await redisService.publisher.keys(`agent-workspace:stream:rs:*:${streamId}`);
    if (keys.length > 0) {
      await redisService.publisher.del(...keys);
    }
  });
});
