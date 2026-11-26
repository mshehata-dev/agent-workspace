import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  computeActiveDurationMs,
  DEFAULT_HARNESS,
  DEFAULT_MODEL,
  HARNESS_CATALOG,
  isValidModelForHarness,
  type ChatDetailDto,
  type ChatSummaryDto,
  type CreateChatInput,
  type HarnessId,
  type MessageDto,
  type MessageRole,
  type SandboxDto,
  type TurnDto,
  type TurnStatus,
  type UpdateChatInput,
} from '@agent-workspace/shared';
import { asc, desc, eq, inArray } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service.js';
import {
  chats,
  messages,
  sandboxes,
  turns,
  type ChatRow,
  type MessageRow,
  type SandboxRow,
  type TurnRow,
} from '../database/schema.js';
import { ChatLifecycleService } from './chat-lifecycle.service.js';
import type { ChatCleanupHook } from './chats.types.js';

const ACTIVE_TURN_STATUSES = new Set<TurnStatus>([
  'STARTING_SANDBOX',
  'RUNNING',
  'WAITING_FOR_USER',
]);

function roundUsd(amount: number): number {
  return Math.round(amount * 1_000_000) / 1_000_000;
}

/** Manages persistent chat sessions, message history, and DTO projection. */
@Injectable()
export class ChatsService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Optional() @Inject(ChatLifecycleService) private readonly cleanupHook?: ChatCleanupHook,
  ) {}

  async listChats(): Promise<ChatSummaryDto[]> {
    const chatRows = await this.database.db
      .select()
      .from(chats)
      .orderBy(desc(chats.updatedAt));

    if (chatRows.length === 0) {
      return [];
    }

    const chatIds = chatRows.map((c) => c.id);
    const [sandboxRows, turnRows] = await Promise.all([
      this.database.db.select().from(sandboxes).where(inArray(sandboxes.chatId, chatIds)),
      this.database.db
        .select()
        .from(turns)
        .where(inArray(turns.chatId, chatIds))
        .orderBy(desc(turns.startedAt)),
    ]);

    const sandboxByChat = new Map(sandboxRows.map((s) => [s.chatId, s]));
    const latestTurnByChat = new Map<string, TurnRow>();
    const costSumByChat = new Map<string, number>();

    for (const turn of turnRows) {
      if (!latestTurnByChat.has(turn.chatId)) {
        latestTurnByChat.set(turn.chatId, turn);
      }
      const turnCost = turn.usageJson?.costUsd ?? 0;
      costSumByChat.set(turn.chatId, (costSumByChat.get(turn.chatId) ?? 0) + turnCost);
    }

    return chatRows.map((chat) =>
      this.toChatSummaryDto(
        chat,
        sandboxByChat.get(chat.id) ?? null,
        this.pickActiveTurn(latestTurnByChat.get(chat.id) ?? null),
        roundUsd(costSumByChat.get(chat.id) ?? 0),
      ),
    );
  }

  async createChat(input: CreateChatInput): Promise<ChatSummaryDto> {
    const defaultHarness = input.defaultHarness ?? DEFAULT_HARNESS;
    const defaultModel = input.defaultModel ?? this.defaultModelForHarness(defaultHarness);
    this.assertValidHarnessModel(defaultHarness, defaultModel);

    const [created] = await this.database.db
      .insert(chats)
      .values({
        title: input.title ?? 'New chat',
        defaultHarness,
        defaultModel,
      })
      .returning();

    if (!created) {
      throw new Error('Failed to create chat');
    }

    return this.toChatSummaryDto(created, null, null, 0);
  }

  async getChatDetail(chatId: string): Promise<ChatDetailDto> {
    const chat = await this.findChatOrThrow(chatId);

    const [relations, messageRows] = await Promise.all([
      this.loadChatSummaryRelations(chatId),
      this.database.db
        .select()
        .from(messages)
        .where(eq(messages.chatId, chatId))
        .orderBy(asc(messages.createdAt)),
    ]);

    return {
      chat: this.toChatSummaryDto(
        chat,
        relations.sandbox,
        relations.activeTurn,
        relations.totalCostUsd,
      ),
      sandbox: relations.sandbox ? this.toSandboxDto(relations.sandbox) : null,
      activeTurn: relations.activeTurn ? this.toTurnDto(relations.activeTurn) : null,
      messages: messageRows.map((m) => this.toMessageDto(m)),
    };
  }

  async updateChat(chatId: string, input: UpdateChatInput): Promise<ChatSummaryDto> {
    const existing = await this.findChatOrThrow(chatId);

    const nextHarness = input.defaultHarness ?? existing.defaultHarness;
    const nextModel =
      input.defaultModel ??
      (input.defaultHarness && input.defaultHarness !== existing.defaultHarness
        ? this.defaultModelForHarness(input.defaultHarness)
        : existing.defaultModel);

    this.assertValidHarnessModel(nextHarness, nextModel);

    const [updated] = await this.database.db
      .update(chats)
      .set({
        title: input.title ?? existing.title,
        defaultHarness: nextHarness,
        defaultModel: nextModel,
        updatedAt: new Date(),
      })
      .where(eq(chats.id, chatId))
      .returning();

    if (!updated) {
      throw new NotFoundException(`Chat ${chatId} not found`);
    }

    const relations = await this.loadChatSummaryRelations(chatId);
    return this.toChatSummaryDto(
      updated,
      relations.sandbox,
      relations.activeTurn,
      relations.totalCostUsd,
    );
  }

  async deleteChat(chatId: string): Promise<{ deleted: true; id: string }> {
    await this.findChatOrThrow(chatId);
    await this.cleanupHook?.beforeChatDelete(chatId);

    const [deleted] = await this.database.db
      .delete(chats)
      .where(eq(chats.id, chatId))
      .returning({ id: chats.id });

    if (!deleted) {
      throw new NotFoundException(`Chat ${chatId} not found`);
    }

    return { deleted: true, id: deleted.id };
  }

  async findChatOrThrow(chatId: string): Promise<ChatRow> {
    const [chat] = await this.database.db
      .select()
      .from(chats)
      .where(eq(chats.id, chatId))
      .limit(1);

    if (!chat) {
      throw new NotFoundException(`Chat ${chatId} not found`);
    }

    return chat;
  }

  async touchChat(chatId: string): Promise<void> {
    await this.database.db
      .update(chats)
      .set({ updatedAt: new Date() })
      .where(eq(chats.id, chatId));
  }

  async upsertMessage(params: {
    id: string;
    chatId: string;
    turnId: string | null;
    role: MessageRole;
    parts: unknown[];
    metadata?: Record<string, unknown> | null;
  }): Promise<MessageDto> {
    const [row] = await this.database.db
      .insert(messages)
      .values({
        id: params.id,
        chatId: params.chatId,
        turnId: params.turnId,
        role: params.role,
        partsJson: params.parts,
        metadataJson: params.metadata ?? null,
      })
      .onConflictDoUpdate({
        target: messages.id,
        set: {
          turnId: params.turnId,
          partsJson: params.parts,
          metadataJson: params.metadata ?? null,
        },
      })
      .returning();

    if (!row) {
      throw new Error(`Failed to persist message ${params.id}`);
    }

    return this.toMessageDto(row);
  }

  private async loadChatSummaryRelations(chatId: string): Promise<{
    sandbox: SandboxRow | null;
    activeTurn: TurnRow | null;
    totalCostUsd: number;
  }> {
    const [sandboxRows, turnRows] = await Promise.all([
      this.database.db.select().from(sandboxes).where(eq(sandboxes.chatId, chatId)).limit(1),
      this.database.db
        .select()
        .from(turns)
        .where(eq(turns.chatId, chatId))
        .orderBy(desc(turns.startedAt)),
    ]);

    const totalCostUsd = roundUsd(
      turnRows.reduce((sum, turn) => sum + (turn.usageJson?.costUsd ?? 0), 0),
    );

    return {
      sandbox: sandboxRows[0] ?? null,
      activeTurn: this.pickActiveTurn(turnRows[0] ?? null),
      totalCostUsd,
    };
  }

  private assertValidHarnessModel(harness: HarnessId, model: string): void {
    if (!isValidModelForHarness(harness, model)) {
      throw new BadRequestException(
        `Model "${model}" is not supported for harness "${harness}"`,
      );
    }
  }

  private defaultModelForHarness(harness: HarnessId): string {
    return HARNESS_CATALOG[harness].models[0]?.id ?? DEFAULT_MODEL;
  }

  private pickActiveTurn(turn: TurnRow | null): TurnRow | null {
    if (!turn) return null;
    return ACTIVE_TURN_STATUSES.has(turn.status) ? turn : null;
  }

  public toChatSummaryDto(
    chat: ChatRow,
    sandbox: SandboxRow | null,
    activeTurn: TurnRow | null,
    totalCostUsd = 0,
  ): ChatSummaryDto {
    return {
      id: chat.id,
      title: chat.title,
      defaultHarness: chat.defaultHarness,
      defaultModel: chat.defaultModel,
      sandboxStatus: sandbox?.status ?? null,
      previewPort: sandbox?.previewPort ?? null,
      activeTurnId: activeTurn?.id ?? null,
      activeStreamId: activeTurn?.activeStreamId ?? null,
      activeTurnStatus: activeTurn?.status ?? null,
      totalCostUsd,
      createdAt: chat.createdAt.toISOString(),
      updatedAt: chat.updatedAt.toISOString(),
    };
  }

  public toSandboxDto(row: SandboxRow): SandboxDto {
    return {
      id: row.id,
      chatId: row.chatId,
      containerId: row.containerId,
      status: row.status,
      errorMessage: row.errorMessage,
      agentSessionId: row.agentSessionId,
      previewPort: row.previewPort,
      lastActiveAt: row.lastActiveAt.toISOString(),
      snapshotKey: row.snapshotKey,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  public toTurnDto(row: TurnRow): TurnDto {
    return {
      id: row.id,
      chatId: row.chatId,
      harness: row.harness,
      model: row.model,
      status: row.status,
      activeStreamId: row.activeStreamId,
      pendingQuestion: row.pendingQuestionJson,
      errorMessage: row.errorMessage,
      startedAt: row.startedAt.toISOString(),
      pausedAt: row.pausedAt ? row.pausedAt.toISOString() : null,
      endedAt: row.endedAt ? row.endedAt.toISOString() : null,
      pausedDurationMs: row.pausedDurationMs,
      activeDurationMs: computeActiveDurationMs({
        startedAt: row.startedAt,
        endedAt: row.endedAt,
        pausedDurationMs: row.pausedDurationMs,
      }),
      usage: row.usageJson,
    };
  }

  public toMessageDto(row: MessageRow): MessageDto {
    return {
      id: row.id,
      chatId: row.chatId,
      turnId: row.turnId,
      role: row.role,
      parts: row.partsJson,
      metadata: row.metadataJson,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
