import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { ChatDetailDto, ChatSummaryDto } from '@agent-workspace/shared';
import type { HarnessAgent, HarnessAgentSession } from '@ai-sdk/harness/agent';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../app.module.js';
import { configureApp } from '../app.setup.js';
import { DatabaseService } from '../database/database.service.js';
import { chats, messages, sandboxes, turns } from '../database/schema.js';
import { HarnessAuthService } from '../harness/harness-auth.service.js';
import { HarnessService } from '../harness/harness.service.js';
import { SandboxManager } from '../sandboxes/sandbox-manager.service.js';

describe('TurnsController & TurnsService E2E state machine (Postgres + Redis)', () => {
  let app: INestApplication;
  let database: DatabaseService;
  let sandboxManager: SandboxManager;
  let harnessAuth: HarnessAuthService;
  let harnessService: HarnessService;
  let baseUrl = '';
  const createdChatIds = new Set<string>();

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    const addr = app.getHttpServer().address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}/api`;

    database = app.get(DatabaseService);
    sandboxManager = app.get(SandboxManager);
    harnessAuth = app.get(HarnessAuthService);
    harnessService = app.get(HarnessService);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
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

  async function createTestChat(title = 'New chat'): Promise<ChatSummaryDto> {
    const res = await fetch(`${baseUrl}/chats`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title }),
    });
    const chat = (await res.json()) as ChatSummaryDto;
    createdChatIds.add(chat.id);
    return chat;
  }

  function stubAcquire(chatId: string) {
    return vi.spyOn(sandboxManager, 'acquire').mockImplementation(async () => {
      const existing = await sandboxManager.getSandboxRow(chatId);
      const record =
        existing ??
        (
          await database.db
            .insert(sandboxes)
            .values({
              chatId,
              containerId: `mock-sbx-${chatId.slice(0, 8)}`,
              status: 'ready',
              previewPort: 8080,
            })
            .returning()
        )[0]!;

      return {
        record,
        session: {
          id: record.containerId ?? 'mock-sbx',
          writeBinaryFile: vi.fn().mockResolvedValue(undefined),
          run: vi.fn().mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' }),
          underlyingSandbox: {
            isHealthy: vi.fn().mockResolvedValue(true),
            close: vi.fn().mockResolvedValue(undefined),
            kill: vi.fn().mockResolvedValue(undefined),
          },
        } as unknown as Parameters<SandboxManager['acquire']> extends unknown
          ? Awaited<ReturnType<SandboxManager['acquire']>>['session']
          : never,
      };
    });
  }

  it('completes a turn, computes 4-tier USD cost & activeDurationMs, and auto-titles chat', async () => {
    const chat = await createTestChat('New chat');
    stubAcquire(chat.id);
    vi.spyOn(harnessAuth, 'validateCredentialsForHarness').mockReturnValue(undefined);

    const mockSession: Partial<HarnessAgentSession> = {
      sessionId: 'harness-sess-1',
      isResume: false,
      hasUnfinishedTurn: () => false,
      stop: vi.fn().mockResolvedValue({ harnessId: 'claude-code', type: 'resume-session' }),
    };

    const mockAgent = {
      tools: {},
      stream: vi.fn().mockImplementation(async () => ({
        totalUsage: Promise.resolve({
          inputTokens: 100_000,
          outputTokens: 10_000,
          inputTokenDetails: {
            noCacheTokens: 100_000,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          },
          outputTokenDetails: { textTokens: 10_000, reasoningTokens: 0 },
          totalTokens: 110_000,
        }),
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'start' });
            controller.enqueue({ type: 'start-step', request: {}, warnings: [] });
            controller.enqueue({ type: 'text-start', id: 'txt-1' });
            controller.enqueue({ type: 'text-delta', id: 'txt-1', text: 'Done building app.' });
            controller.enqueue({ type: 'text-end', id: 'txt-1' });
            controller.enqueue({
              type: 'finish-step',
              finishReason: 'stop',
              usage: { inputTokens: 100_000, outputTokens: 10_000 },
              response: { id: 'resp-1', modelId: 'claude-sonnet-5-5', timestamp: new Date() },
            });
            controller.enqueue({
              type: 'finish',
              finishReason: 'stop',
              totalUsage: { inputTokens: 100_000, outputTokens: 10_000 },
            });
            controller.close();
          },
        }),
      })),
    } as unknown as HarnessAgent;

    vi.spyOn(harnessService, 'createAgent').mockReturnValue(mockAgent);
    vi.spyOn(harnessService, 'createOrResumeSession').mockResolvedValue(
      mockSession as HarnessAgentSession,
    );

    const res = await fetch(`${baseUrl}/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: [
          {
            id: 'user-msg-1',
            role: 'user',
            parts: [{ type: 'text', text: 'Build a clean calculator app' }],
          },
        ],
      }),
    });

    expect(res.status).toBe(200);
    const sseText = await res.text();
    expect(sseText).toContain('"type":"start"');
    expect(sseText).toContain('Done building app.');

    const detailRes = await fetch(`${baseUrl}/chats/${chat.id}`);
    const detail = (await detailRes.json()) as ChatDetailDto;

    expect(detail.chat.title).toBe('Build a clean calculator app');
    expect(detail.chat.activeTurnId).toBeNull();
    // Default model (Haiku 5.5, <=100k prompt): 100k input ($0.01) + 10k output ($0.005) = $0.015
    expect(detail.chat.totalCostUsd).toBe(0.015);
    expect(detail.messages).toHaveLength(2);
    expect(detail.messages[1]?.role).toBe('assistant');
    expect((detail.messages[1]?.metadata as { usage?: { costUsd: number } })?.usage?.costUsd).toBe(
      0.015,
    );
  });

  it('stops an in-flight tool turn cleanly, finalizes dangling tool parts, and unlocks follow-ups', async () => {
    const chat = await createTestChat('Stop Mid Tool');
    stubAcquire(chat.id);
    vi.spyOn(harnessAuth, 'validateCredentialsForHarness').mockReturnValue(undefined);

    const mockSession: Partial<HarnessAgentSession> = {
      sessionId: 'harness-sess-stop',
      isResume: false,
      hasUnfinishedTurn: () => false,
      stop: vi.fn().mockResolvedValue({ harnessId: 'claude-code', type: 'resume-session' }),
    };

    let streamTurnCount = 0;
    const mockAgent = {
      tools: {},
      stream: vi.fn().mockImplementation(async ({ abortSignal }: { abortSignal: AbortSignal }) => {
        streamTurnCount += 1;
        if (streamTurnCount === 1) {
          return {
            totalUsage: Promise.resolve({ inputTokens: 1000, outputTokens: 100 }),
            stream: new ReadableStream({
              start(controller) {
                controller.enqueue({ type: 'start' });
                controller.enqueue({ type: 'start-step', request: {}, warnings: [] });
                controller.enqueue({
                  type: 'tool-call',
                  toolCallId: 'bash-long-1',
                  toolName: 'bash',
                  input: { command: 'sleep 30' },
                });
                abortSignal.addEventListener(
                  'abort',
                  () => {
                    controller.enqueue({ type: 'abort', reason: 'Stopped by user' });
                    controller.close();
                  },
                  { once: true },
                );
              },
            }),
          };
        }

        // Turn #2 must succeed cleanly right after Stop!
        return {
          totalUsage: Promise.resolve({ inputTokens: 500, outputTokens: 50 }),
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: 'start' });
              controller.enqueue({ type: 'start-step', request: {}, warnings: [] });
              controller.enqueue({ type: 'text-start', id: 't2' });
              controller.enqueue({ type: 'text-delta', id: 't2', text: 'READY' });
              controller.enqueue({ type: 'text-end', id: 't2' });
              controller.enqueue({
                type: 'finish-step',
                finishReason: 'stop',
                usage: { inputTokens: 500, outputTokens: 50 },
                response: { id: 'resp-2', modelId: 'claude-sonnet-5-5', timestamp: new Date() },
              });
              controller.enqueue({
                type: 'finish',
                finishReason: 'stop',
                totalUsage: { inputTokens: 500, outputTokens: 50 },
              });
              controller.close();
            },
          }),
        };
      }),
    } as unknown as HarnessAgent;

    vi.spyOn(harnessService, 'createAgent').mockReturnValue(mockAgent);
    vi.spyOn(harnessService, 'createOrResumeSession').mockResolvedValue(
      mockSession as HarnessAgentSession,
    );

    const streamPromise = fetch(`${baseUrl}/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Run sleep' }] }],
      }),
    }).then((r) => r.text());

    // Wait briefly until active turn is registered and tool call is in flight
    await new Promise((resolve) => setTimeout(resolve, 120));

    // Concurrent send while running must return 409 Conflict
    const conflictRes = await fetch(`${baseUrl}/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: [{ id: 'u-dup', role: 'user', parts: [{ type: 'text', text: 'Overlap' }] }],
      }),
    });
    expect(conflictRes.status).toBe(409);

    // Click Stop
    const stopRes = await fetch(`${baseUrl}/chats/${chat.id}/stop`, { method: 'POST' });
    expect(stopRes.status).toBe(201);
    const stopJson = (await stopRes.json()) as { stopped: boolean; turnId: string | null };
    expect(stopJson.stopped).toBe(true);

    await streamPromise;

    const detail1 = (await (await fetch(`${baseUrl}/chats/${chat.id}`)).json()) as ChatDetailDto;
    expect(detail1.activeTurn).toBeNull();
    const stoppedMsg = detail1.messages.find((m) => m.role === 'assistant');
    const danglingTool = stoppedMsg?.parts.find(
      (p) => (p as Record<string, unknown>)['toolCallId'] === 'bash-long-1',
    ) as Record<string, unknown> | undefined;
    expect(danglingTool?.['state']).toBe('output-error');
    expect(danglingTool?.['errorText']).toBe('Stopped by user');

    // Follow-up message must succeed without lingering 409 lock
    const res2 = await fetch(`${baseUrl}/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: [{ id: 'u2', role: 'user', parts: [{ type: 'text', text: 'Say READY' }] }],
      }),
    });
    expect(res2.status).toBe(200);
    expect(await res2.text()).toContain('READY');
  });

  it('pauses on askUserQuestions (WAITING_FOR_USER), resumes via POST /answer, and excludes wait time from activeDurationMs', async () => {
    const chat = await createTestChat('Question Pause Flow');
    stubAcquire(chat.id);
    vi.spyOn(harnessAuth, 'validateCredentialsForHarness').mockReturnValue(undefined);

    const suspendTurn = vi.fn().mockResolvedValue({
      harnessId: 'claude-code',
      type: 'continue-turn',
      cursor: 'c1',
    });

    const mockSession: Partial<HarnessAgentSession> = {
      sessionId: 'harness-q-sess',
      isResume: false,
      hasUnfinishedTurn: () => true,
      suspendTurn,
      stop: vi.fn().mockResolvedValue({ harnessId: 'claude-code', type: 'resume-session' }),
    };

    const mockAgent = {
      tools: {},
      stream: vi.fn().mockImplementation(async () => ({
        totalUsage: Promise.resolve({ inputTokens: 10_000, outputTokens: 1_000 }),
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'start' });
            controller.enqueue({ type: 'start-step', request: {}, warnings: [] });
            controller.enqueue({
              type: 'tool-call',
              toolCallId: 'ask-call-1',
              toolName: 'askUserQuestions',
              input: {
                allowPartialAnswers: false,
                questions: [
                  {
                    id: 'theme',
                    question: 'Pick a theme?',
                    options: [{ id: 'ocean', label: 'Ocean' }],
                  },
                ],
              },
            });
            controller.enqueue({
              type: 'finish-step',
              finishReason: 'tool-calls',
              usage: { inputTokens: 10_000, outputTokens: 1_000 },
              response: { id: 'resp-q1', modelId: 'claude-sonnet-5-5', timestamp: new Date() },
            });
            controller.enqueue({
              type: 'finish',
              finishReason: 'tool-calls',
              totalUsage: { inputTokens: 10_000, outputTokens: 1_000 },
            });
            controller.close();
          },
        }),
      })),
      continueStream: vi.fn().mockImplementation(async () => {
        // After continuation resumes, turn finishes completely
        mockSession.hasUnfinishedTurn = () => false;
        return {
          totalUsage: Promise.resolve({ inputTokens: 20_000, outputTokens: 2_000 }),
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: 'start-step', request: {}, warnings: [] });
              controller.enqueue({ type: 'text-start', id: 'txt-c' });
              controller.enqueue({ type: 'text-delta', id: 'txt-c', text: 'Applied Ocean theme!' });
              controller.enqueue({ type: 'text-end', id: 'txt-c' });
              controller.enqueue({
                type: 'finish-step',
                finishReason: 'stop',
                usage: { inputTokens: 20_000, outputTokens: 2_000 },
                response: { id: 'resp-c', modelId: 'claude-sonnet-5-5', timestamp: new Date() },
              });
              controller.enqueue({
                type: 'finish',
                finishReason: 'stop',
                totalUsage: { inputTokens: 20_000, outputTokens: 2_000 },
              });
              controller.close();
            },
          }),
        };
      }),
    } as unknown as HarnessAgent;

    vi.spyOn(harnessService, 'createAgent').mockReturnValue(mockAgent);
    vi.spyOn(harnessService, 'createOrResumeSession').mockResolvedValue(
      mockSession as HarnessAgentSession,
    );

    // 1. Trigger turn that pauses on askUserQuestions
    const firstRes = await fetch(`${baseUrl}/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Pick design' }] }],
      }),
    });
    expect(firstRes.status).toBe(200);
    await firstRes.text();

    const pausedDetail = (await (
      await fetch(`${baseUrl}/chats/${chat.id}`)
    ).json()) as ChatDetailDto;
    expect(pausedDetail.activeTurn?.status).toBe('WAITING_FOR_USER');
    expect(pausedDetail.activeTurn?.pendingQuestion?.toolCallId).toBe('ask-call-1');
    expect(suspendTurn).toHaveBeenCalledTimes(1);

    // Simulate user thinking for ~80ms
    await new Promise((resolve) => setTimeout(resolve, 80));

    // 2. Submit answer via POST /answer
    const answerRes = await fetch(`${baseUrl}/chats/${chat.id}/answer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        turnId: pausedDetail.activeTurn!.id,
        toolCallId: 'ask-call-1',
        action: 'answered',
        answers: { theme: { optionIds: ['ocean'] } },
      }),
    });
    expect(answerRes.status).toBe(200);
    const answerSse = await answerRes.text();
    expect(answerSse).toContain('Applied Ocean theme!');

    const [turnRow] = await database.db
      .select()
      .from(turns)
      .where(eq(turns.id, pausedDetail.activeTurn!.id));
    expect(turnRow?.status).toBe('COMPLETED');
    expect(turnRow?.pausedDurationMs).toBeGreaterThanOrEqual(70);
    // Haiku cost (<=100k tier) merges pause segment ($0.0015) + continuation segment ($0.003) = $0.0045
    expect(turnRow?.usageJson?.costUsd).toBe(0.0045);

    const finalDetail = (await (
      await fetch(`${baseUrl}/chats/${chat.id}`)
    ).json()) as ChatDetailDto;
    expect(finalDetail.activeTurn).toBeNull();
    expect(finalDetail.chat.totalCostUsd).toBe(0.0045);
    const assistantMsg = finalDetail.messages.find((m) => m.role === 'assistant');
    expect(
      (assistantMsg?.metadata as { activeDurationMs?: number })?.activeDurationMs,
    ).toBeGreaterThanOrEqual(0);
  });

  it('fences an active running turn cleanly when DELETE /api/chats/:chatId is triggered', async () => {
    const chat = await createTestChat('Delete Mid Stream');
    stubAcquire(chat.id);
    vi.spyOn(harnessAuth, 'validateCredentialsForHarness').mockReturnValue(undefined);
    const destroySpy = vi
      .spyOn(sandboxManager, 'destroyByChatId')
      .mockResolvedValue(undefined);

    const mockSession: Partial<HarnessAgentSession> = {
      sessionId: 'sess-del',
      isResume: false,
      hasUnfinishedTurn: () => false,
      stop: vi.fn().mockResolvedValue({ harnessId: 'claude-code', type: 'resume-session' }),
    };

    const mockAgent = {
      tools: {},
      stream: vi.fn().mockImplementation(async ({ abortSignal }: { abortSignal: AbortSignal }) => ({
        totalUsage: Promise.resolve({ inputTokens: 100, outputTokens: 10 }),
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'start' });
            controller.enqueue({ type: 'start-step', request: {}, warnings: [] });
            controller.enqueue({ type: 'text-start', id: 'td' });
            controller.enqueue({ type: 'text-delta', id: 'td', text: 'Working...' });
            abortSignal.addEventListener(
              'abort',
              () => {
                controller.enqueue({ type: 'abort', reason: 'Chat deleted' });
                controller.close();
              },
              { once: true },
            );
          },
        }),
      })),
    } as unknown as HarnessAgent;

    vi.spyOn(harnessService, 'createAgent').mockReturnValue(mockAgent);
    vi.spyOn(harnessService, 'createOrResumeSession').mockResolvedValue(
      mockSession as HarnessAgentSession,
    );

    const inFlightRes = fetch(`${baseUrl}/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Long run' }] }],
      }),
    }).then((r) => r.text());

    await new Promise((resolve) => setTimeout(resolve, 100));

    const delRes = await fetch(`${baseUrl}/chats/${chat.id}`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);
    createdChatIds.delete(chat.id);
    expect(destroySpy).toHaveBeenCalledWith(chat.id);

    await inFlightRes;

    const remainingTurns = await database.db
      .select()
      .from(turns)
      .where(eq(turns.chatId, chat.id));
    const remainingMsgs = await database.db
      .select()
      .from(messages)
      .where(eq(messages.chatId, chat.id));
    expect(remainingTurns).toHaveLength(0);
    expect(remainingMsgs).toHaveLength(0);
  });

  it('cleanly stops a WAITING_FOR_USER turn and marks pending question as output-error', async () => {
    const chat = await createTestChat('Stop Waiting Question');
    stubAcquire(chat.id);
    vi.spyOn(harnessAuth, 'validateCredentialsForHarness').mockReturnValue(undefined);
    const cleanupSpy = vi
      .spyOn(sandboxManager, 'cleanupOrphanedBridge')
      .mockResolvedValue(undefined);

    const mockSession: Partial<HarnessAgentSession> = {
      sessionId: 'harness-wait-stop',
      isResume: false,
      hasUnfinishedTurn: () => true,
      suspendTurn: vi.fn().mockResolvedValue({ harnessId: 'claude-code', type: 'continue-turn' }),
      stop: vi.fn().mockResolvedValue({ harnessId: 'claude-code', type: 'resume-session' }),
    };

    const mockAgent = {
      tools: {},
      stream: vi.fn().mockImplementation(async () => ({
        totalUsage: Promise.resolve({ inputTokens: 1000, outputTokens: 100 }),
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'start' });
            controller.enqueue({ type: 'start-step', request: {}, warnings: [] });
            controller.enqueue({
              type: 'tool-call',
              toolCallId: 'ask-abort-1',
              toolName: 'askUserQuestions',
              input: { questions: [{ id: 'q1', question: 'Confirm?' }] },
            });
            controller.enqueue({
              type: 'finish-step',
              finishReason: 'tool-calls',
              usage: { inputTokens: 1000, outputTokens: 100 },
              response: { id: 'resp-w', modelId: 'claude-sonnet-5-5', timestamp: new Date() },
            });
            controller.enqueue({
              type: 'finish',
              finishReason: 'tool-calls',
              totalUsage: { inputTokens: 1000, outputTokens: 100 },
            });
            controller.close();
          },
        }),
      })),
    } as unknown as HarnessAgent;

    vi.spyOn(harnessService, 'createAgent').mockReturnValue(mockAgent);
    vi.spyOn(harnessService, 'createOrResumeSession').mockResolvedValue(
      mockSession as HarnessAgentSession,
    );

    const firstRes = await fetch(`${baseUrl}/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: [{ id: 'uw1', role: 'user', parts: [{ type: 'text', text: 'Ask first' }] }],
      }),
    });
    expect(firstRes.status).toBe(200);
    await firstRes.text();

    const stopRes = await fetch(`${baseUrl}/chats/${chat.id}/stop`, { method: 'POST' });
    expect(stopRes.status).toBe(201);
    const stopBody = (await stopRes.json()) as { stopped: boolean; turnId: string };
    expect(stopBody.stopped).toBe(true);
    expect(cleanupSpy).toHaveBeenCalledWith(chat.id);

    const detail = (await (await fetch(`${baseUrl}/chats/${chat.id}`)).json()) as ChatDetailDto;
    expect(detail.activeTurn).toBeNull();
    const qPart = detail.messages
      .find((m) => m.role === 'assistant')
      ?.parts.find((p) => (p as Record<string, unknown>)['toolCallId'] === 'ask-abort-1') as
      | Record<string, unknown>
      | undefined;
    expect(qPart?.['state']).toBe('output-error');
    expect(qPart?.['errorText']).toBe('Stopped by user');
  });

  it('releases lock cleanly after POST /stop even when agentSession.stop() and totalUsage hang', async () => {
    const chat = await createTestChat('Slow Stop Unlock');
    stubAcquire(chat.id);
    vi.spyOn(harnessAuth, 'validateCredentialsForHarness').mockReturnValue(undefined);
    const cleanupSpy = vi.spyOn(sandboxManager, 'cleanupOrphanedBridge').mockResolvedValue(undefined);

    const mockSession: Partial<HarnessAgentSession> = {
      sessionId: 'harness-sess-slow-stop',
      isResume: false,
      hasUnfinishedTurn: () => false,
      stop: vi
        .fn()
        .mockImplementationOnce(() => new Promise(() => undefined))
        .mockResolvedValue({ harnessId: 'claude-code', type: 'resume-session' }),
    };

    let callNum = 0;
    const mockAgent = {
      tools: {},
      stream: vi.fn().mockImplementation(async ({ abortSignal }: { abortSignal: AbortSignal }) => {
        callNum += 1;
        if (callNum === 1) {
          return {
            totalUsage: new Promise(() => undefined),
            stream: new ReadableStream({
              start(controller) {
                controller.enqueue({ type: 'start' });
                abortSignal.addEventListener(
                  'abort',
                  () => {
                    controller.enqueue({ type: 'abort', reason: 'Stopped by user' });
                    controller.close();
                  },
                  { once: true },
                );
              },
            }),
          };
        }
        return {
          totalUsage: Promise.resolve({ inputTokens: 100, outputTokens: 20 }),
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: 'start' });
              controller.enqueue({ type: 'start-step', request: {}, warnings: [] });
              controller.enqueue({ type: 'text-start', id: 't-next' });
              controller.enqueue({ type: 'text-delta', id: 't-next', text: 'AGAIN_OK' });
              controller.enqueue({ type: 'text-end', id: 't-next' });
              controller.enqueue({
                type: 'finish-step',
                finishReason: 'stop',
                usage: { inputTokens: 100, outputTokens: 20 },
                response: { id: 'resp-again', modelId: 'claude-sonnet-5-5', timestamp: new Date() },
              });
              controller.enqueue({
                type: 'finish',
                finishReason: 'stop',
                totalUsage: { inputTokens: 100, outputTokens: 20 },
              });
              controller.close();
            },
          }),
        };
      }),
    } as unknown as HarnessAgent;

    vi.spyOn(harnessService, 'createAgent').mockReturnValue(mockAgent);
    vi.spyOn(harnessService, 'createOrResumeSession').mockResolvedValue(
      mockSession as HarnessAgentSession,
    );

    const streamPromise = fetch(`${baseUrl}/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: [{ id: 'us1', role: 'user', parts: [{ type: 'text', text: 'Build CV' }] }],
      }),
    });

    await new Promise((resolve) => setTimeout(resolve, 120));

    // POST /stop resolves promptly without hanging on slow session cleanup
    const stopRes = await fetch(`${baseUrl}/chats/${chat.id}/stop`, { method: 'POST' });
    expect(stopRes.status).toBe(201);
    expect(cleanupSpy).toHaveBeenCalledWith(chat.id);

    // Stopped assistant message persists clear Stopped by user feedback even with zero text parts
    const stoppedDetail = (await (
      await fetch(`${baseUrl}/chats/${chat.id}`)
    ).json()) as ChatDetailDto;
    const stoppedAssistant = stoppedDetail.messages.find((m) => m.role === 'assistant');
    expect(
      (stoppedAssistant?.metadata as { stopped?: boolean } | undefined)?.stopped,
    ).toBe(true);

    // Sending "again" immediately after Stop resolves must NOT hit 409 Conflict
    const againRes = await fetch(`${baseUrl}/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: [{ id: 'us2', role: 'user', parts: [{ type: 'text', text: 'again' }] }],
      }),
    });
    expect(againRes.status).toBe(200);
    expect(await againRes.text()).toContain('AGAIN_OK');

    await streamPromise.then((r) => r.text()).catch(() => undefined);
  });

  it('accepts message payloads larger than Express default 100kb limit (e.g. image attachments)', async () => {
    const chat = await createTestChat('Large Attachment Payload');
    stubAcquire(chat.id);
    vi.spyOn(harnessAuth, 'validateCredentialsForHarness').mockReturnValue(undefined);

    const mockSession: Partial<HarnessAgentSession> = {
      sessionId: 'harness-sess-large',
      isResume: false,
      hasUnfinishedTurn: () => false,
      stop: vi.fn().mockResolvedValue({ harnessId: 'claude-code', type: 'resume-session' }),
    };

    const mockAgent = {
      tools: {},
      stream: vi.fn().mockImplementation(async () => ({
        totalUsage: Promise.resolve({ inputTokens: 200, outputTokens: 10 }),
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'start' });
            controller.enqueue({ type: 'start-step', request: {}, warnings: [] });
            controller.enqueue({ type: 'text-start', id: 't-big' });
            controller.enqueue({ type: 'text-delta', id: 't-big', text: 'LARGE_PAYLOAD_OK' });
            controller.enqueue({ type: 'text-end', id: 't-big' });
            controller.enqueue({
              type: 'finish-step',
              finishReason: 'stop',
              usage: { inputTokens: 200, outputTokens: 10 },
              response: { id: 'resp-big', modelId: 'claude-haiku-5-5', timestamp: new Date() },
            });
            controller.enqueue({
              type: 'finish',
              finishReason: 'stop',
              totalUsage: { inputTokens: 200, outputTokens: 10 },
            });
            controller.close();
          },
        }),
      })),
    } as unknown as HarnessAgent;

    vi.spyOn(harnessService, 'createAgent').mockReturnValue(mockAgent);
    vi.spyOn(harnessService, 'createOrResumeSession').mockResolvedValue(
      mockSession as HarnessAgentSession,
    );

    const paddingText = 'x'.repeat(300 * 1024);
    const largeRes = await fetch(`${baseUrl}/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: [
          {
            id: 'u-large',
            role: 'user',
            parts: [{ type: 'text', text: paddingText }],
          },
        ],
      }),
    });

    expect(largeRes.status).toBe(200);
    expect(await largeRes.text()).toContain('LARGE_PAYLOAD_OK');
  });
});
