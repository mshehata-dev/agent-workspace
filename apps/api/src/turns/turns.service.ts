import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import crypto from 'node:crypto';
import {
  computeActiveDurationMs,
  DEFAULT_MODEL,
  HARNESS_CATALOG,
  type AnswerQuestionInput,
  type HarnessId,
  type TurnStatus,
  type TurnUsage,
} from '@agent-workspace/shared';
import {
  JsonToSseTransformStream,
  createUIMessageStream,
  toUIMessageStream,
  type LanguageModelUsage,
  type ToolResultPart,
  type UIMessage,
} from 'ai';
import type { HarnessAgent, HarnessAgentSession } from '@ai-sdk/harness/agent';
import { asc, desc, eq, inArray } from 'drizzle-orm';
import type { Response } from 'express';
import { ChatLifecycleService } from '../chats/chat-lifecycle.service.js';
import { ChatsService } from '../chats/chats.service.js';
import { env } from '../config/env.js';
import { DatabaseService } from '../database/database.service.js';
import { messages, turns, type MessageRow, type TurnRow } from '../database/schema.js';
import { HarnessAuthService } from '../harness/harness-auth.service.js';
import { HarnessService } from '../harness/harness.service.js';
import { SandboxManager } from '../sandboxes/sandbox-manager.service.js';
import { StreamsService } from '../streams/streams.service.js';
import { prepareHarnessUserPrompt } from './turn-attachment.helper.js';
import {
  buildNormalizedTurnUsageFromSteps,
  buildPriorContextSummary,
  computeResumedPauseDurationMs,
  deriveAutoChatTitle,
  extractAnsweredQuestionContinuation,
  extractPendingQuestion,
  finalizeDanglingToolParts,
  formatTurnErrorMessage,
  isPgUniqueViolation,
  mergeTurnUsage,
  type SendMessagesRequest,
} from './turn-utils.js';

interface ActiveTurnExecution {
  turnId: string;
  chatId: string;
  abortController: AbortController;
  stopRequested: boolean;
  completionPromise: Promise<void>;
  resolveCompletion: () => void;
  agent?: HarnessAgent;
  session?: HarnessAgentSession;
}

const RUNNING_STATUSES: TurnStatus[] = ['STARTING_SANDBOX', 'RUNNING'];
const STOP_LOCK_WAIT_MS = 500;
const STOPPED_USAGE_WAIT_MS = 100;
const STOPPED_SESSION_WAIT_MS = 350;

function raceWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  return Promise.race([
    promise.catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
  ]);
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(new DOMException('Stopped by user', 'AbortError'));
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      promise.catch(() => undefined);
      reject(new DOMException('Stopped by user', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/**
 * Orchestrates turn execution state machine (`STARTING_SANDBOX` -> `RUNNING`
 * <-> `WAITING_FOR_USER` -> `COMPLETED` | `STOPPED` | `FAILED`), SSE streaming,
 * partial stop persistence, deletion fencing, and duration/cost telemetry.
 */
@Injectable()
export class TurnsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TurnsService.name);
  private readonly activeTurnsByChat = new Map<string, ActiveTurnExecution>();
  private readonly fencedTurnIds = new Set<string>();

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(ChatsService) private readonly chatsService: ChatsService,
    @Inject(ChatLifecycleService) private readonly chatLifecycle: ChatLifecycleService,
    @Inject(SandboxManager) private readonly sandboxManager: SandboxManager,
    @Inject(HarnessService) private readonly harnessService: HarnessService,
    @Inject(HarnessAuthService) private readonly harnessAuth: HarnessAuthService,
    @Inject(StreamsService) private readonly streamsService: StreamsService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.chatLifecycle.registerBeforeChatDelete(10, (chatId) =>
      this.fenceAndStopForChatDelete(chatId),
    );

    if (process.env.VITEST) {
      return;
    }

    const orphaned = await this.database.db
      .update(turns)
      .set({
        status: 'FAILED',
        activeStreamId: null,
        endedAt: new Date(),
        errorMessage: 'Backend restarted while turn was in progress.',
      })
      .where(inArray(turns.status, RUNNING_STATUSES))
      .returning({ id: turns.id });

    if (orphaned.length > 0) {
      this.logger.warn(
        `Marked ${orphaned.length} orphaned in-flight turn(s) as FAILED after restart`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    for (const active of this.activeTurnsByChat.values()) {
      active.stopRequested = true;
      active.abortController.abort(new Error('Server shutting down'));
      active.resolveCompletion();
    }
    this.activeTurnsByChat.clear();
  }

  async handleMessagesRequest(
    chatId: string,
    body: SendMessagesRequest,
    res: Response,
  ): Promise<void> {
    const chat = await this.chatsService.findChatOrThrow(chatId);

    if (this.activeTurnsByChat.has(chatId)) {
      throw new ConflictException('A turn is already running for this chat.');
    }

    const incomingMessages = body.messages as unknown as UIMessage[];
    const lastMessage = incomingMessages[incomingMessages.length - 1];
    if (!lastMessage) {
      throw new BadRequestException('messages array must not be empty');
    }

    // Check if client is resuming a WAITING_FOR_USER turn via useChat addToolOutput().
    const latestTurn = await this.getLatestTurn(chatId);
    if (latestTurn?.status === 'WAITING_FOR_USER' && lastMessage.role === 'assistant') {
      const answered = extractAnsweredQuestionContinuation(lastMessage, latestTurn);
      if (answered) {
        await this.persistAnsweredQuestionMessage(
          chatId,
          latestTurn.id,
          lastMessage,
        );
        await this.executeQuestionContinuation(
          chatId,
          latestTurn,
          answered,
          incomingMessages,
          res,
        );
        return;
      }
    }

    if (latestTurn?.status === 'WAITING_FOR_USER') {
      throw new ConflictException(
        'This chat is waiting for your answer to an open question. Answer or stop the turn first.',
      );
    }

    if (lastMessage.role !== 'user') {
      throw new BadRequestException(
        'Expected a trailing user message or a completed question response.',
      );
    }

    const harnessId: HarnessId = body.harness ?? chat.defaultHarness;
    const model =
      body.model ??
      (harnessId !== chat.defaultHarness
        ? HARNESS_CATALOG[harnessId].models[0]?.id ?? DEFAULT_MODEL
        : chat.defaultModel);
    this.harnessAuth.validateCredentialsForHarness(harnessId);

    if (harnessId !== chat.defaultHarness || model !== chat.defaultModel) {
      await this.chatsService.updateChat(chatId, {
        defaultHarness: harnessId,
        defaultModel: model,
      });
    }

    if (chat.title === 'New chat') {
      const autoTitle = deriveAutoChatTitle(lastMessage);
      if (autoTitle) {
        await this.chatsService.updateChat(chatId, { title: autoTitle });
      }
    }

    const streamId = crypto.randomUUID();
    let createdTurn: TurnRow | undefined;
    try {
      const [inserted] = await this.database.db
        .insert(turns)
        .values({
          chatId,
          harness: harnessId,
          model,
          status: 'STARTING_SANDBOX',
          activeStreamId: streamId,
          startedAt: new Date(),
        })
        .returning();
      createdTurn = inserted;
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new ConflictException(
          'An active turn is already running or waiting for input on this chat.',
        );
      }
      throw error;
    }

    if (!createdTurn) {
      throw new Error('Failed to create turn record');
    }

    await this.chatsService.upsertMessage({
      id: lastMessage.id || crypto.randomUUID(),
      chatId,
      turnId: null,
      role: 'user',
      parts: (lastMessage.parts ?? []) as unknown[],
      metadata: (lastMessage.metadata as Record<string, unknown> | undefined) ?? null,
    });
    await this.chatsService.touchChat(chatId);

    const execution = this.createExecution(createdTurn.id, chatId);
    this.activeTurnsByChat.set(chatId, execution);

    try {
      const priorDbMessages = await this.database.db
        .select()
        .from(messages)
        .where(eq(messages.chatId, chatId))
        .orderBy(asc(messages.createdAt));

      const sseStream = await this.streamsService.createStream(streamId, () =>
        this.buildTurnUiStream({
          execution,
          turn: createdTurn,
          harnessId,
          model,
          originalMessages: incomingMessages,
          userMessage: lastMessage,
          priorDbMessages,
        }).pipeThrough(new JsonToSseTransformStream()),
      );

      if (!sseStream) {
        throw new Error('Failed to initialize resumable UI stream');
      }

      await this.streamsService.pipeToExpressResponse(sseStream, res);
    } catch (error) {
      this.cleanupExecution(execution);
      const message = formatTurnErrorMessage(error, 'Failed to start response stream');
      await this.finalizeFailedTurn(createdTurn, message).catch(() => undefined);
      throw error;
    }
  }

  async handleAnswerRequest(
    chatId: string,
    input: AnswerQuestionInput,
    res: Response,
  ): Promise<void> {
    await this.chatsService.findChatOrThrow(chatId);

    if (this.activeTurnsByChat.has(chatId)) {
      throw new ConflictException('A turn is already running for this chat.');
    }

    const [turn] = await this.database.db
      .select()
      .from(turns)
      .where(eq(turns.id, input.turnId))
      .limit(1);

    if (!turn || turn.chatId !== chatId) {
      throw new NotFoundException(`Turn ${input.turnId} not found for chat ${chatId}`);
    }

    if (turn.status !== 'WAITING_FOR_USER') {
      throw new ConflictException(
        `Turn ${turn.id} is not waiting for a user answer (status: ${turn.status}).`,
      );
    }

    this.harnessAuth.validateCredentialsForHarness(turn.harness);

    const dbMessages = await this.database.db
      .select()
      .from(messages)
      .where(eq(messages.chatId, chatId))
      .orderBy(asc(messages.createdAt));

    const originalMessages: UIMessage[] = dbMessages.map((row) => ({
      id: row.id,
      role: row.role,
      parts: row.partsJson as UIMessage['parts'],
      metadata: row.metadataJson ?? undefined,
    }));

    const outputPayload =
      input.action === 'declined' || input.action === 'cancelled'
        ? { action: input.action }
        : {
            action: input.action,
            answers: input.answers ?? {},
          };

    const lastAssistant = [...originalMessages]
      .reverse()
      .find((m) => m.role === 'assistant');

    if (lastAssistant) {
      lastAssistant.parts = lastAssistant.parts.map((part) => {
        const record = part as Record<string, unknown>;
        if (
          record['type'] === 'tool-askUserQuestions' &&
          record['toolCallId'] === input.toolCallId
        ) {
          return {
            ...record,
            state: 'output-available',
            output: outputPayload,
          } as UIMessage['parts'][number];
        }
        return part;
      });
      await this.persistAnsweredQuestionMessage(chatId, turn.id, lastAssistant);
    }

    await this.executeQuestionContinuation(
      chatId,
      turn,
      {
        toolCallId: input.toolCallId,
        output: outputPayload,
      },
      originalMessages,
      res,
    );
  }

  async stopActiveTurn(
    chatId: string,
  ): Promise<{ stopped: boolean; turnId: string | null }> {
    await this.chatsService.findChatOrThrow(chatId);
    const active = this.activeTurnsByChat.get(chatId);

    if (active) {
      active.stopRequested = true;
      active.abortController.abort(new Error('Stopped by user'));
      if (active.session) {
        void active.session.stop().catch(() => undefined);
      }

      await Promise.race([
        active.completionPromise,
        new Promise<void>((resolve) => setTimeout(resolve, STOP_LOCK_WAIT_MS)),
      ]);

      // Ensure turn lock is released before returning so follow-up messages never 409.
      if (this.activeTurnsByChat.get(chatId) === active) {
        const latest = await this.getLatestTurn(chatId);
        if (latest && latest.id === active.turnId && latest.endedAt === null) {
          await this.persistStoppedOutcome({
            chatId,
            turn: latest,
          }).catch(() => undefined);
        }
        // Fence after finalizing so late background stream shutdown cannot overwrite a follow-up turn.
        this.fencedTurnIds.add(active.turnId);
        this.cleanupExecution(active);
        void this.sandboxManager.cleanupOrphanedBridge(chatId).catch(() => undefined);
      }

      return { stopped: true, turnId: active.turnId };
    }

    const latest = await this.getLatestTurn(chatId);
    if (
      latest &&
      (latest.status === 'STARTING_SANDBOX' ||
        latest.status === 'RUNNING' ||
        latest.status === 'WAITING_FOR_USER')
    ) {
      if (latest.status === 'WAITING_FOR_USER') {
        await this.sandboxManager.cleanupOrphanedBridge(chatId);
      }

      await this.persistStoppedOutcome({
        chatId,
        turn: latest,
      });

      return { stopped: true, turnId: latest.id };
    }

    return { stopped: false, turnId: null };
  }

  /** Called by ChatLifecycleService (order 10) before sandbox teardown & cascade delete. */
  async fenceAndStopForChatDelete(chatId: string): Promise<void> {
    const active = this.activeTurnsByChat.get(chatId);
    if (!active) return;

    this.fencedTurnIds.add(active.turnId);
    active.stopRequested = true;
    active.abortController.abort(new Error('Chat deleted'));

    await Promise.race([
      active.completionPromise,
      new Promise<void>((resolve) => setTimeout(resolve, 2500)),
    ]);

    this.activeTurnsByChat.delete(chatId);
  }

  private createExecution(turnId: string, chatId: string): ActiveTurnExecution {
    let resolveCompletion!: () => void;
    const completionPromise = new Promise<void>((resolve) => {
      resolveCompletion = resolve;
    });
    return {
      turnId,
      chatId,
      abortController: new AbortController(),
      stopRequested: false,
      completionPromise,
      resolveCompletion,
    };
  }

  private cleanupExecution(execution: ActiveTurnExecution): void {
    if (this.activeTurnsByChat.get(execution.chatId) === execution) {
      this.activeTurnsByChat.delete(execution.chatId);
    }
    execution.resolveCompletion();
  }

  private async persistAnsweredQuestionMessage(
    chatId: string,
    turnId: string,
    assistantMessage: UIMessage,
  ): Promise<void> {
    if (!assistantMessage.id) return;
    await this.chatsService.upsertMessage({
      id: assistantMessage.id,
      chatId,
      turnId,
      role: 'assistant',
      parts: (assistantMessage.parts ?? []) as unknown[],
      metadata:
        (assistantMessage.metadata as Record<string, unknown> | undefined) ?? null,
    });
  }

  private async executeQuestionContinuation(
    chatId: string,
    turn: TurnRow,
    answered: { toolCallId: string; output: unknown },
    originalMessages: UIMessage[],
    res: Response,
  ): Promise<void> {
    const now = new Date();
    const totalPausedMs = computeResumedPauseDurationMs(turn, now);
    const streamId = crypto.randomUUID();

    const [updatedTurn] = await this.database.db
      .update(turns)
      .set({
        status: 'RUNNING',
        activeStreamId: streamId,
        pausedAt: null,
        pausedDurationMs: totalPausedMs,
        pendingQuestionJson: null,
      })
      .where(eq(turns.id, turn.id))
      .returning();

    const targetTurn = updatedTurn ?? {
      ...turn,
      pausedAt: null,
      pausedDurationMs: totalPausedMs,
    };
    const execution = this.createExecution(targetTurn.id, chatId);
    this.activeTurnsByChat.set(chatId, execution);

    const sseStream = await this.streamsService.createStream(streamId, () =>
      this.buildContinuationUiStream({
        execution,
        turn: targetTurn,
        answered,
        originalMessages,
      }).pipeThrough(new JsonToSseTransformStream()),
    );

    if (!sseStream) {
      this.cleanupExecution(execution);
      throw new Error('Failed to initialize continuation UI stream');
    }

    await this.streamsService.pipeToExpressResponse(sseStream, res);
  }

  private buildTurnUiStream(params: {
    execution: ActiveTurnExecution;
    turn: TurnRow;
    harnessId: HarnessId;
    model: string;
    originalMessages: UIMessage[];
    userMessage: UIMessage;
    priorDbMessages: MessageRow[];
  }) {
    const {
      execution,
      turn,
      harnessId,
      model,
      originalMessages,
      userMessage,
      priorDbMessages,
    } = params;

    return createUIMessageStream<UIMessage>({
      originalMessages,
      generateId: () => crypto.randomUUID(),
      onError: (error) =>
        formatTurnErrorMessage(error, 'Agent execution failed'),
      execute: async ({ writer }) => {
        let streamMerged = false;
        let agentSession: HarnessAgentSession | undefined;
        const assistantMessageId = crypto.randomUUID();
        try {
          writer.write({
            type: 'start',
            messageId: assistantMessageId,
            messageMetadata: {
              turnId: turn.id,
              harness: harnessId,
              model,
            },
          });

          const { record, session: sandboxSession } =
            await this.sandboxManager.acquire(
              execution.chatId,
              execution.abortController.signal,
            );

          if (execution.abortController.signal.aborted || execution.stopRequested) {
            await this.persistStoppedOutcome({
              chatId: execution.chatId,
              turn,
              messageId: assistantMessageId,
            });
            return;
          }

          const hasLiveBridgeAttach =
            record.harnessResumeState != null &&
            record.harnessResumeState['harnessId'] === harnessId &&
            record.harnessResumeState['type'] === 'resume-session' &&
            typeof (record.harnessResumeState['data'] as Record<string, unknown> | undefined)?.[
              'bridge'
            ] === 'object';

          if (!hasLiveBridgeAttach) {
            await this.sandboxManager.cleanupOrphanedBridge(execution.chatId);
            if (execution.abortController.signal.aborted || execution.stopRequested) {
              await this.persistStoppedOutcome({
                chatId: execution.chatId,
                turn,
                messageId: assistantMessageId,
              });
              return;
            }
          }

          if (!this.isTurnFenced(turn.id)) {
            await this.database.db
              .update(turns)
              .set({ status: 'RUNNING' })
              .where(eq(turns.id, turn.id));
          }

          const agent = this.harnessService.createAgent({ harnessId, model });
          agentSession = await raceWithAbort(
            this.harnessService.createOrResumeSession({
              agent,
              harnessId,
              sandboxSession,
              existingSessionId: record.agentSessionId,
              resumeState: record.harnessResumeState,
              abortSignal: execution.abortController.signal,
            }),
            execution.abortController.signal,
          );

          execution.agent = agent;
          execution.session = agentSession;

          if (execution.abortController.signal.aborted || execution.stopRequested) {
            await raceWithTimeout(agentSession.stop(), STOPPED_SESSION_WAIT_MS);
            await this.persistStoppedOutcome({
              chatId: execution.chatId,
              turn,
              messageId: assistantMessageId,
            });
            return;
          }

          const priorContextPrefix =
            !agentSession.isResume && priorDbMessages.length > 1
              ? buildPriorContextSummary(priorDbMessages, userMessage.id)
              : undefined;

          const promptMessage = await raceWithAbort(
            prepareHarnessUserPrompt({
              parts: (userMessage.parts ?? []) as unknown[],
              sandboxSession,
              workspaceDir: env.SANDBOX_WORKSPACE_DIR,
              priorContextPrefix,
            }),
            execution.abortController.signal,
          );

          if (execution.abortController.signal.aborted || execution.stopRequested) {
            await raceWithTimeout(agentSession.stop(), STOPPED_SESSION_WAIT_MS);
            await this.persistStoppedOutcome({
              chatId: execution.chatId,
              turn,
              messageId: assistantMessageId,
            });
            return;
          }

          const result = await raceWithAbort(
            agent.stream({
              session: agentSession,
              prompt: [promptMessage],
              abortSignal: execution.abortController.signal,
            }),
            execution.abortController.signal,
          );
          void Promise.resolve(result.totalUsage).catch(() => undefined);
          if (result.steps) {
            void Promise.resolve(result.steps).catch(() => undefined);
          }

          const uiStream = toUIMessageStream({
            stream: result.stream,
            tools: agent.tools,
            sendStart: false,
            sendReasoning: true,
            originalMessages,
            generateMessageId: () => assistantMessageId,
            onError: (error) => {
              const msg = formatTurnErrorMessage(error, 'Agent stream failed');
              this.logger.warn(`Turn ${turn.id} stream error: ${msg}`);
              return msg;
            },
            messageMetadata: ({ part }) =>
              this.buildStreamMessageMetadata(turn, part.type),
            onStepEnd: async ({ responseMessage }) => {
              await this.persistAssistantMessage(execution.chatId, turn.id, responseMessage);
            },
            onEnd: async ({ responseMessage, isAborted, outcome }) => {
              try {
                await this.handleStreamFinished({
                  execution,
                  turn,
                  agentSession: agentSession!,
                  responseMessage,
                  isAborted,
                  outcome,
                  totalUsagePromise: result.totalUsage,
                  stepsPromise: result.steps,
                });
              } finally {
                this.cleanupExecution(execution);
              }
            },
          });

          streamMerged = true;
          writer.merge(this.trackUiStream(uiStream, execution));
        } catch (error) {
          if (agentSession) {
            await raceWithTimeout(agentSession.stop(), STOPPED_SESSION_WAIT_MS);
          }
          if (execution.stopRequested || execution.abortController.signal.aborted) {
            void this.sandboxManager.cleanupOrphanedBridge(execution.chatId).catch(() => undefined);
            await this.persistStoppedOutcome({
              chatId: execution.chatId,
              turn,
              messageId: assistantMessageId,
            });
            return;
          }
          const msg = formatTurnErrorMessage(error, 'Agent execution failed');
          this.logger.error(`Turn ${turn.id} failed: ${msg}`);
          await this.finalizeFailedTurn(turn, msg);
          throw error;
        } finally {
          if (!streamMerged) {
            this.cleanupExecution(execution);
          }
        }
      },
    });
  }

  private buildContinuationUiStream(params: {
    execution: ActiveTurnExecution;
    turn: TurnRow;
    answered: { toolCallId: string; output: unknown };
    originalMessages: UIMessage[];
  }) {
    const { execution, turn, answered, originalMessages } = params;

    return createUIMessageStream<UIMessage>({
      originalMessages,
      generateId: () => crypto.randomUUID(),
      onError: (error) =>
        formatTurnErrorMessage(error, 'Continuation execution failed'),
      execute: async ({ writer }) => {
        let streamMerged = false;
        let agentSession: HarnessAgentSession | undefined;
        const existingAssistantId =
          [...originalMessages].reverse().find((m) => m.role === 'assistant')?.id ??
          crypto.randomUUID();
        try {
          writer.write({
            type: 'start',
            messageId: existingAssistantId,
            messageMetadata: {
              turnId: turn.id,
              harness: turn.harness,
              model: turn.model,
            },
          });

          const { record, session: sandboxSession } =
            await this.sandboxManager.acquire(
              execution.chatId,
              execution.abortController.signal,
            );

          if (!record.agentSessionId || !record.harnessResumeState) {
            throw new Error(
              'Missing suspended session state for continuing the agent question.',
            );
          }

          const agent = this.harnessService.createAgent({
            harnessId: turn.harness,
            model: turn.model,
          });
          agentSession = await raceWithAbort(
            this.harnessService.createOrResumeSession({
              agent,
              harnessId: turn.harness,
              sandboxSession,
              existingSessionId: record.agentSessionId,
              continueFrom: record.harnessResumeState,
              abortSignal: execution.abortController.signal,
            }),
            execution.abortController.signal,
          );

          execution.agent = agent;
          execution.session = agentSession;

          const continuationPart: ToolResultPart = {
            type: 'tool-result',
            toolCallId: answered.toolCallId,
            toolName: 'askUserQuestions',
            output: {
              type: 'json',
              value: answered.output as never,
            },
          };

          const result = await raceWithAbort(
            agent.continueStream({
              session: agentSession,
              toolResultContinuations: [continuationPart],
              abortSignal: execution.abortController.signal,
            }),
            execution.abortController.signal,
          );
          void Promise.resolve(result.totalUsage).catch(() => undefined);
          if (result.steps) {
            void Promise.resolve(result.steps).catch(() => undefined);
          }

          const uiStream = toUIMessageStream({
            stream: result.stream,
            tools: agent.tools,
            sendStart: false,
            sendReasoning: true,
            originalMessages,
            generateMessageId: () => existingAssistantId,
            onError: (error) => {
              const msg = formatTurnErrorMessage(error, 'Agent continuation failed');
              this.logger.warn(`Turn continuation ${turn.id} error: ${msg}`);
              return msg;
            },
            messageMetadata: ({ part }) =>
              this.buildStreamMessageMetadata(turn, part.type),
            onStepEnd: async ({ responseMessage }) => {
              await this.persistAssistantMessage(execution.chatId, turn.id, responseMessage);
            },
            onEnd: async ({ responseMessage, isAborted, outcome }) => {
              try {
                await this.handleStreamFinished({
                  execution,
                  turn,
                  agentSession: agentSession!,
                  responseMessage,
                  isAborted,
                  outcome,
                  totalUsagePromise: result.totalUsage,
                  stepsPromise: result.steps,
                });
              } finally {
                this.cleanupExecution(execution);
              }
            },
          });

          streamMerged = true;
          writer.merge(this.trackUiStream(uiStream, execution));
        } catch (error) {
          if (agentSession) {
            await raceWithTimeout(agentSession.stop(), STOPPED_SESSION_WAIT_MS);
          }
          if (execution.stopRequested || execution.abortController.signal.aborted) {
            void this.sandboxManager.cleanupOrphanedBridge(execution.chatId).catch(() => undefined);
            await this.persistStoppedOutcome({
              chatId: execution.chatId,
              turn,
            });
            return;
          }
          const msg = formatTurnErrorMessage(error, 'Continuation execution failed');
          this.logger.error(`Turn continuation ${turn.id} failed: ${msg}`);
          await this.finalizeFailedTurn(turn, msg);
          throw error;
        } finally {
          if (!streamMerged) {
            this.cleanupExecution(execution);
          }
        }
      },
    });
  }

  private trackUiStream<T>(
    stream: ReadableStream<T>,
    execution: ActiveTurnExecution,
  ): ReadableStream<T> {
    const reader = stream.getReader();
    return new ReadableStream<T>({
      pull: async (controller) => {
        try {
          const { done, value } = await reader.read();
          if (done) {
            reader.releaseLock();
            this.cleanupExecution(execution);
            controller.close();
            return;
          }
          controller.enqueue(value);
        } catch (error) {
          reader.releaseLock();
          this.cleanupExecution(execution);
          controller.error(error);
        }
      },
      cancel: async (reason) => {
        try {
          await reader.cancel(reason);
        } finally {
          reader.releaseLock();
          this.cleanupExecution(execution);
        }
      },
    });
  }

  private async handleStreamFinished(params: {
    execution: ActiveTurnExecution;
    turn: TurnRow;
    agentSession: HarnessAgentSession;
    responseMessage: UIMessage;
    isAborted: boolean;
    outcome?: { status: string; error?: unknown };
    totalUsagePromise: PromiseLike<LanguageModelUsage>;
    stepsPromise?: PromiseLike<ReadonlyArray<{ usage?: LanguageModelUsage }>>;
  }): Promise<void> {
    const {
      execution,
      turn,
      agentSession,
      responseMessage,
      isAborted,
      outcome,
      totalUsagePromise,
      stepsPromise,
    } = params;

    if (this.isTurnFenced(turn.id)) {
      await raceWithTimeout(agentSession.stop(), STOPPED_SESSION_WAIT_MS);
      return;
    }

    const isStopped =
      execution.stopRequested || isAborted || outcome?.status === 'aborted';
    const isFailed = !isStopped && outcome?.status === 'failed';

    const segmentUsage = isStopped
      ? await raceWithTimeout(
          this.extractNormalizedUsage(turn.model, totalUsagePromise, stepsPromise),
          STOPPED_USAGE_WAIT_MS,
        )
      : await this.extractNormalizedUsage(turn.model, totalUsagePromise, stepsPromise);
    const totalUsage = mergeTurnUsage(turn.usageJson, segmentUsage, turn.model);

    if (
      !isStopped &&
      !isFailed &&
      agentSession.hasUnfinishedTurn()
    ) {
      const pendingQuestion = extractPendingQuestion(responseMessage, turn.id);
      if (pendingQuestion) {
        await this.persistAssistantMessage(execution.chatId, turn.id, responseMessage, {
          turnId: turn.id,
          harness: turn.harness,
          model: turn.model,
          ...(totalUsage ? { usage: totalUsage } : {}),
        });

        try {
          const continueState = await agentSession.suspendTurn();
          if (!this.isTurnFenced(turn.id)) {
            await this.sandboxManager.updateHarnessSessionState({
              chatId: execution.chatId,
              agentSessionId: agentSession.sessionId,
              harnessResumeState: continueState as unknown as Record<string, unknown>,
            });
          }
        } catch (error) {
          this.logger.warn(
            `Failed to suspend session ${agentSession.sessionId} on question: ${error instanceof Error ? error.message : String(error)}`,
          );
        }

        if (!this.isTurnFenced(turn.id)) {
          await this.database.db
            .update(turns)
            .set({
              status: 'WAITING_FOR_USER',
              activeStreamId: null,
              pausedAt: new Date(),
              pendingQuestionJson: pendingQuestion,
              usageJson: totalUsage,
            })
            .where(eq(turns.id, turn.id));
        }
        return;
      }
    }

    try {
      const resumeState = isStopped
        ? await raceWithTimeout(agentSession.stop(), STOPPED_SESSION_WAIT_MS)
        : await agentSession.stop();
      if (resumeState && !this.isTurnFenced(turn.id)) {
        await this.sandboxManager.updateHarnessSessionState({
          chatId: execution.chatId,
          agentSessionId: agentSession.sessionId,
          harnessResumeState: resumeState as unknown as Record<string, unknown>,
        });
      } else if (isStopped && !resumeState) {
        void this.sandboxManager.cleanupOrphanedBridge(execution.chatId).catch(() => undefined);
      }
    } catch (error) {
      this.logger.warn(
        `Could not persist harness resume state for chat ${execution.chatId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      await this.sandboxManager.cleanupOrphanedBridge(execution.chatId);
    }

    if (this.isTurnFenced(turn.id)) {
      return;
    }

    const endedAt = new Date();
    const activeDurationMs = computeActiveDurationMs({
      startedAt: turn.startedAt,
      endedAt,
      pausedDurationMs: turn.pausedDurationMs,
    });

    const finalizedParts =
      isStopped || isFailed
        ? finalizeDanglingToolParts(
            (responseMessage.parts ?? []) as unknown[],
            isStopped ? 'Stopped by user' : 'Interrupted due to error',
          )
        : ((responseMessage.parts ?? []) as unknown[]);

    if (isStopped) {
      await this.persistStoppedOutcome({
        chatId: execution.chatId,
        turn,
        messageId: responseMessage.id || undefined,
        parts: finalizedParts,
        usage: totalUsage,
        endedAt,
      });
      return;
    }

    await this.persistAssistantMessage(
      execution.chatId,
      turn.id,
      {
        ...responseMessage,
        parts: finalizedParts as UIMessage['parts'],
      },
      {
        turnId: turn.id,
        harness: turn.harness,
        model: turn.model,
        ...(activeDurationMs != null ? { activeDurationMs } : {}),
        ...(totalUsage ? { usage: totalUsage } : {}),
      },
    );

    if (isFailed) {
      const errMsg = formatTurnErrorMessage(outcome?.error, 'Agent stream failed');
      this.logger.error(`Turn ${turn.id} ended with stream failure: ${errMsg}`);
      await this.finalizeFailedTurn(turn, errMsg, totalUsage, endedAt);
      return;
    }

    await this.database.db
      .update(turns)
      .set({
        status: 'COMPLETED',
        activeStreamId: null,
        pendingQuestionJson: null,
        endedAt,
        usageJson: totalUsage,
      })
      .where(eq(turns.id, turn.id));

    await this.chatsService.touchChat(execution.chatId);
  }

  private async persistAssistantMessage(
    chatId: string,
    turnId: string,
    responseMessage: UIMessage,
    metadataOverride?: Record<string, unknown>,
  ): Promise<void> {
    if (!responseMessage.id || this.isTurnFenced(turnId)) return;
    await this.chatsService.upsertMessage({
      id: responseMessage.id,
      chatId,
      turnId,
      role: 'assistant',
      parts: (responseMessage.parts ?? []) as unknown[],
      metadata:
        metadataOverride ??
        (responseMessage.metadata as Record<string, unknown> | undefined) ?? {
          turnId,
        },
    });
  }

  private async finalizeLatestAssistantDanglingTools(
    chatId: string,
    turnId: string,
    reason: string,
  ): Promise<void> {
    if (this.isTurnFenced(turnId)) return;
    const [assistantMsg] = await this.database.db
      .select()
      .from(messages)
      .where(eq(messages.turnId, turnId))
      .orderBy(desc(messages.createdAt))
      .limit(1);

    if (!assistantMsg || assistantMsg.role !== 'assistant') return;
    const cleanedParts = finalizeDanglingToolParts(assistantMsg.partsJson, reason);
    await this.chatsService.upsertMessage({
      id: assistantMsg.id,
      chatId,
      turnId,
      role: 'assistant',
      parts: cleanedParts,
      metadata: assistantMsg.metadataJson,
    });
  }

  private async persistStoppedOutcome(params: {
    chatId: string;
    turn: Pick<TurnRow, 'id' | 'harness' | 'model' | 'startedAt' | 'pausedAt' | 'pausedDurationMs'>;
    messageId?: string;
    parts?: unknown[];
    usage?: TurnUsage | null;
    endedAt?: Date;
  }): Promise<void> {
    if (this.isTurnFenced(params.turn.id)) return;
    const endedAt = params.endedAt ?? new Date();
    const activeDurationMs = computeActiveDurationMs({
      startedAt: params.turn.startedAt,
      endedAt,
      pausedDurationMs: params.turn.pausedDurationMs,
    });

    const [existingMsg] = await this.database.db
      .select()
      .from(messages)
      .where(eq(messages.turnId, params.turn.id))
      .orderBy(desc(messages.createdAt))
      .limit(1);

    const existingAssistant =
      existingMsg && existingMsg.role === 'assistant' ? existingMsg : null;

    const rawParts = params.parts ?? existingAssistant?.partsJson ?? [];
    const cleanedParts = finalizeDanglingToolParts(rawParts, 'Stopped by user');
    const targetMessageId =
      existingAssistant?.id ?? params.messageId ?? crypto.randomUUID();

    await this.chatsService.upsertMessage({
      id: targetMessageId,
      chatId: params.chatId,
      turnId: params.turn.id,
      role: 'assistant',
      parts: cleanedParts,
      metadata: {
        ...(existingAssistant?.metadataJson ?? {}),
        turnId: params.turn.id,
        harness: params.turn.harness,
        model: params.turn.model,
        stopped: true,
        ...(activeDurationMs != null ? { activeDurationMs } : {}),
        ...(params.usage ? { usage: params.usage } : {}),
      },
    });

    await this.finalizeStoppedTurn(params.turn, params.usage, endedAt);
  }

  private async finalizeStoppedTurn(
    turn: Pick<TurnRow, 'id' | 'pausedAt' | 'pausedDurationMs'>,
    usage?: TurnUsage | null,
    endedAt: Date = new Date(),
  ): Promise<void> {
    if (this.isTurnFenced(turn.id)) return;
    const totalPausedMs = turn.pausedAt
      ? computeResumedPauseDurationMs(turn, endedAt)
      : turn.pausedDurationMs;

    await this.database.db
      .update(turns)
      .set({
        status: 'STOPPED',
        activeStreamId: null,
        pendingQuestionJson: null,
        pausedAt: null,
        pausedDurationMs: totalPausedMs,
        endedAt,
        ...(usage !== undefined ? { usageJson: usage } : {}),
      })
      .where(eq(turns.id, turn.id));
  }

  private async finalizeFailedTurn(
    turn: Pick<TurnRow, 'id' | 'pausedAt' | 'pausedDurationMs'>,
    errorMessage: string,
    usage?: TurnUsage | null,
    endedAt: Date = new Date(),
  ): Promise<void> {
    if (this.isTurnFenced(turn.id)) return;
    const totalPausedMs = turn.pausedAt
      ? computeResumedPauseDurationMs(turn, endedAt)
      : turn.pausedDurationMs;

    await this.database.db
      .update(turns)
      .set({
        status: 'FAILED',
        activeStreamId: null,
        pendingQuestionJson: null,
        pausedAt: null,
        pausedDurationMs: totalPausedMs,
        endedAt,
        errorMessage,
        ...(usage !== undefined ? { usageJson: usage } : {}),
      })
      .where(eq(turns.id, turn.id));
  }

  private isTurnFenced(turnId: string): boolean {
    return this.fencedTurnIds.has(turnId);
  }

  private async getLatestTurn(chatId: string): Promise<TurnRow | null> {
    const [latest] = await this.database.db
      .select()
      .from(turns)
      .where(eq(turns.chatId, chatId))
      .orderBy(desc(turns.startedAt))
      .limit(1);
    return latest ?? null;
  }

  private buildStreamMessageMetadata(
    turn: Pick<TurnRow, 'id' | 'harness' | 'model' | 'startedAt' | 'pausedDurationMs'>,
    partType: string,
  ): Record<string, unknown> | undefined {
    if (partType === 'start') {
      return {
        turnId: turn.id,
        harness: turn.harness,
        model: turn.model,
      };
    }

    if (partType === 'finish') {
      const activeDurationMs = computeActiveDurationMs({
        startedAt: turn.startedAt,
        endedAt: new Date(),
        pausedDurationMs: turn.pausedDurationMs,
      });
      return {
        turnId: turn.id,
        harness: turn.harness,
        model: turn.model,
        ...(activeDurationMs != null ? { activeDurationMs } : {}),
      };
    }

    return undefined;
  }

  private async extractNormalizedUsage(
    model: string,
    usagePromise: PromiseLike<LanguageModelUsage>,
    stepsPromise?: PromiseLike<ReadonlyArray<{ usage?: LanguageModelUsage }>>,
  ): Promise<TurnUsage | null> {
    try {
      const raw = await usagePromise;
      const steps = stepsPromise
        ? await Promise.resolve(stepsPromise).catch(() => undefined)
        : undefined;
      return buildNormalizedTurnUsageFromSteps(model, raw, steps);
    } catch {
      return null;
    }
  }
}
