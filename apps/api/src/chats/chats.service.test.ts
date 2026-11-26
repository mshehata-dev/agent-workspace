import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { DatabaseService } from '../database/database.service.js';
import type { ChatRow, TurnRow } from '../database/schema.js';
import { ChatsService } from './chats.service.js';
import type { ChatCleanupHook } from './chats.types.js';

function makeChatRow(overrides: Partial<ChatRow> = {}): ChatRow {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    id: '11111111-1111-4111-8111-111111111111',
    title: 'New chat',
    defaultHarness: 'claude-code',
    defaultModel: 'claude-sonnet-5-5',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('ChatsService unit behavior', () => {
  it('projects activeDurationMs cleanly in toTurnDto', () => {
    const service = new ChatsService({} as DatabaseService);
    const baseRow: TurnRow = {
      id: '22222222-2222-4222-8222-222222222222',
      chatId: '11111111-1111-4111-8111-111111111111',
      harness: 'claude-code',
      model: 'claude-sonnet-5-5',
      status: 'COMPLETED',
      activeStreamId: null,
      pendingQuestionJson: null,
      errorMessage: null,
      startedAt: new Date('2026-01-01T00:00:00.000Z'),
      pausedAt: null,
      endedAt: new Date('2026-01-01T00:00:25.000Z'),
      pausedDurationMs: 10_000,
      usageJson: null,
    };

    const completed = service.toTurnDto(baseRow);
    expect(completed.activeDurationMs).toBe(15_000);

    const running = service.toTurnDto({
      ...baseRow,
      status: 'RUNNING',
      endedAt: null,
    });
    expect(running.activeDurationMs).toBeNull();
  });

  it('rejects mismatched harness and model combinations in createChat', async () => {
    const insertSpy = vi.fn();
    const fakeDb = { db: { insert: insertSpy } } as unknown as DatabaseService;
    const service = new ChatsService(fakeDb);

    await expect(
      service.createChat({
        defaultHarness: 'opencode',
        defaultModel: 'claude-sonnet-5-5',
      }),
    ).rejects.toThrow(BadRequestException);

    expect(insertSpy).not.toHaveBeenCalled();
  });

  it('defaults opencode harness to anthropic/claude-sonnet-5-5', async () => {
    const row = makeChatRow({
      defaultHarness: 'opencode',
      defaultModel: 'anthropic/claude-sonnet-5-5',
    });
    const returning = vi.fn().mockResolvedValue([row]);
    const values = vi.fn().mockReturnValue({ returning });
    const insert = vi.fn().mockReturnValue({ values });

    const service = new ChatsService({ db: { insert } } as unknown as DatabaseService);
    const created = await service.createChat({ defaultHarness: 'opencode' });

    expect(values).toHaveBeenCalledWith({
      title: 'New chat',
      defaultHarness: 'opencode',
      defaultModel: 'anthropic/claude-sonnet-5-5',
    });
    expect(created.defaultModel).toBe('anthropic/claude-sonnet-5-5');
    expect(created.totalCostUsd).toBe(0);
  });

  it('executes cleanupHook before deleting the chat row', async () => {
    const callOrder: string[] = [];
    const chat = makeChatRow();

    const selectLimit = vi.fn().mockResolvedValue([chat]);
    const selectWhere = vi.fn().mockReturnValue({ limit: selectLimit });
    const selectFrom = vi.fn().mockReturnValue({ where: selectWhere });

    const deleteReturning = vi.fn().mockImplementation(async () => {
      callOrder.push('db.delete');
      return [{ id: chat.id }];
    });
    const deleteWhere = vi.fn().mockReturnValue({ returning: deleteReturning });
    const del = vi.fn().mockReturnValue({ where: deleteWhere });

    const hook: ChatCleanupHook = {
      beforeChatDelete: vi.fn().mockImplementation(async () => {
        callOrder.push('cleanupHook.beforeChatDelete');
      }),
    };

    const service = new ChatsService(
      {
        db: {
          select: vi.fn().mockReturnValue({ from: selectFrom }),
          delete: del,
        },
      } as unknown as DatabaseService,
      hook,
    );

    const result = await service.deleteChat(chat.id);
    expect(result).toEqual({ deleted: true, id: chat.id });
    expect(hook.beforeChatDelete).toHaveBeenCalledWith(chat.id);
    expect(callOrder).toEqual(['cleanupHook.beforeChatDelete', 'db.delete']);
  });

  it('throws NotFoundException when deleting an unknown chat', async () => {
    const selectLimit = vi.fn().mockResolvedValue([]);
    const selectWhere = vi.fn().mockReturnValue({ limit: selectLimit });
    const selectFrom = vi.fn().mockReturnValue({ where: selectWhere });

    const service = new ChatsService({
      db: { select: vi.fn().mockReturnValue({ from: selectFrom }) },
    } as unknown as DatabaseService);

    await expect(
      service.deleteChat('11111111-1111-4111-8111-111111111111'),
    ).rejects.toThrow(NotFoundException);
  });
});
