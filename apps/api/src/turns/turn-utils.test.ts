import type { TurnUsage } from '@agent-workspace/shared';
import type { UIMessage } from 'ai';
import { describe, expect, it, vi } from 'vitest';
import type { MessageRow } from '../database/schema.js';
import { prepareHarnessUserPrompt } from './turn-attachment.helper.js';
import {
  buildNormalizedTurnUsage,
  buildNormalizedTurnUsageFromSteps,
  buildPriorContextSummary,
  computeResumedPauseDurationMs,
  deriveAutoChatTitle,
  extractAnsweredQuestionContinuation,
  extractPendingQuestion,
  finalizeDanglingToolParts,
  mergeTurnUsage,
} from './turn-utils.js';

describe('Turn pure helpers (turn-utils & attachments)', () => {
  it('finalizes dangling tool parts without altering completed tools or text', () => {
    const parts = [
      { type: 'text', text: 'Working on it...' },
      {
        type: 'tool-bash',
        toolCallId: 'tc-done',
        state: 'output-available',
        output: { stdout: 'ok' },
      },
      {
        type: 'tool-bash',
        toolCallId: 'tc-inflight',
        state: 'input-available',
        input: { command: 'sleep 20' },
      },
      {
        type: 'tool-askUserQuestions',
        toolCallId: 'tc-ask',
        state: 'input-streaming',
      },
    ];

    const cleaned = finalizeDanglingToolParts(parts, 'Stopped by user');
    expect(cleaned).toEqual([
      { type: 'text', text: 'Working on it...' },
      {
        type: 'tool-bash',
        toolCallId: 'tc-done',
        state: 'output-available',
        output: { stdout: 'ok' },
      },
      {
        type: 'tool-bash',
        toolCallId: 'tc-inflight',
        state: 'output-error',
        input: { command: 'sleep 20' },
        errorText: 'Stopped by user',
      },
      {
        type: 'tool-askUserQuestions',
        toolCallId: 'tc-ask',
        state: 'output-error',
        errorText: 'Stopped by user',
      },
    ]);
  });

  it('computes 4-tier USD cost and merges pause/continue usage segments', () => {
    const seg1 = buildNormalizedTurnUsage('claude-sonnet-5-5', {
      inputTokens: 170_000,
      outputTokens: 10_000,
      inputTokenDetails: {
        noCacheTokens: 100_000,
        cacheReadTokens: 50_000,
        cacheWriteTokens: 20_000,
      },
      outputTokenDetails: {
        textTokens: 10_000,
        reasoningTokens: 0,
      },
      totalTokens: 180_000,
    });
    expect(seg1).not.toBeNull();
    expect(seg1?.inputTokens).toBe(100_000);
    expect(seg1?.contextUsedTokens).toBe(180_000);
    // 0.1*2 + 0.02*2.5 + 0.05*0.1 + 0.01*10 = 0.2 + 0.05 + 0.005 + 0.1 = 0.355
    expect(seg1?.costUsd).toBe(0.355);

    // Falls back to subtracting cacheRead/cacheWrite from total inputTokens when noCacheTokens is absent
    const haikuWithCache = buildNormalizedTurnUsage('claude-haiku-5-5', {
      inputTokens: 52_475,
      outputTokens: 1_173,
      inputTokenDetails: {
        noCacheTokens: undefined,
        cacheReadTokens: 43_878,
        cacheWriteTokens: 8_593,
      },
      outputTokenDetails: {
        textTokens: 1_173,
        reasoningTokens: undefined,
      },
      totalTokens: 53_648,
    });
    expect(haikuWithCache?.inputTokens).toBe(4);
    expect(haikuWithCache?.contextUsedTokens).toBe(53_648);
    // Prompt = 52,475 <= 100k -> (4*0.1 + 8593*0.125 + 43878*0.01 + 1173*0.5) / 1e6 = 0.002099805 -> 0.0021
    expect(haikuWithCache?.costUsd).toBe(0.0021);

    const seg2: TurnUsage = {
      inputTokens: 50_000,
      cacheWriteTokens: 0,
      cacheReadTokens: 100_000,
      outputTokens: 5_000,
      costUsd: 0.16,
      contextUsedTokens: 155_000,
      contextLimitTokens: 200_000,
      byModel: [
        {
          model: 'claude-sonnet-5-5',
          inputTokens: 50_000,
          cacheWriteTokens: 0,
          cacheReadTokens: 100_000,
          outputTokens: 5_000,
          costUsd: 0.16,
        },
      ],
    };

    const merged = mergeTurnUsage(seg1, seg2, 'claude-sonnet-5-5');
    expect(merged?.inputTokens).toBe(150_000);
    expect(merged?.cacheReadTokens).toBe(150_000);
    expect(merged?.costUsd).toBe(0.515);
    expect(merged?.byModel).toHaveLength(1);
    expect(merged?.byModel?.[0]?.costUsd).toBe(0.515);
  });

  it('prices multi-step Haiku turns per step so cumulative prompts under 100k stay in standard tier', () => {
    const usage = buildNormalizedTurnUsageFromSteps(
      'claude-haiku-5-5',
      {
        inputTokens: 133_500,
        outputTokens: 2_000,
        inputTokenDetails: {
          noCacheTokens: 2_000,
          cacheWriteTokens: 46_000,
          cacheReadTokens: 85_500,
        },
        outputTokenDetails: { textTokens: 2_000, reasoningTokens: 0 },
        totalTokens: 135_500,
      },
      [
        {
          usage: {
            inputTokens: 40_000,
            outputTokens: 500,
            inputTokenDetails: {
              noCacheTokens: 1_000,
              cacheWriteTokens: 39_000,
              cacheReadTokens: 0,
            },
            outputTokenDetails: { textTokens: 500, reasoningTokens: 0 },
            totalTokens: 40_500,
          },
        },
        {
          usage: {
            inputTokens: 45_500,
            outputTokens: 500,
            inputTokenDetails: {
              noCacheTokens: 500,
              cacheWriteTokens: 5_000,
              cacheReadTokens: 40_000,
            },
            outputTokenDetails: { textTokens: 500, reasoningTokens: 0 },
            totalTokens: 46_000,
          },
        },
        {
          usage: {
            inputTokens: 48_000,
            outputTokens: 1_000,
            inputTokenDetails: {
              noCacheTokens: 500,
              cacheWriteTokens: 2_000,
              cacheReadTokens: 45_500,
            },
            outputTokenDetails: { textTokens: 1_000, reasoningTokens: 0 },
            totalTokens: 49_000,
          },
        },
      ],
    );

    // Step 1: 0.005225 + Step 2: 0.001325 + Step 3: 0.001255 = $0.007805
    expect(usage?.costUsd).toBe(0.007805);
    expect(usage?.contextUsedTokens).toBe(49_000);
    expect(usage?.inputTokens).toBe(2_000);
    expect(usage?.cacheWriteTokens).toBe(46_000);
    expect(usage?.cacheReadTokens).toBe(85_500);

    // Zero-token inferred step still falls back to totalUsage cleanly
    const fallbackUsage = buildNormalizedTurnUsageFromSteps(
      'claude-haiku-5-5',
      {
        inputTokens: 100_000,
        outputTokens: 10_000,
        inputTokenDetails: {
          noCacheTokens: 100_000,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
        outputTokenDetails: { textTokens: 10_000, reasoningTokens: 0 },
        totalTokens: 110_000,
      },
      [{
        usage: {
          inputTokens: 0,
          outputTokens: 0,
          inputTokenDetails: { noCacheTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
          outputTokenDetails: { textTokens: 0, reasoningTokens: 0 },
          totalTokens: 0,
        },
      }],
    );
    expect(fallbackUsage?.costUsd).toBe(0.015);
  });

  it('computes accumulated WAITING_FOR_USER pause durations cleanly', () => {
    const pausedAt = new Date('2026-01-01T00:01:00.000Z');
    const resumedAt = new Date('2026-01-01T00:01:25.000Z');

    expect(
      computeResumedPauseDurationMs(
        { pausedAt, pausedDurationMs: 5_000 },
        resumedAt,
      ),
    ).toBe(30_000);
  });

  it('extracts pending and answered askUserQuestions payloads cleanly', () => {
    const pendingMsg = {
      id: 'm1',
      role: 'assistant',
      parts: [
        {
          type: 'tool-askUserQuestions',
          toolCallId: 'q-1',
          state: 'input-available',
          input: {
            allowPartialAnswers: true,
            questions: [{ id: 'db', question: 'Which DB?' }],
          },
        },
      ],
    } as unknown as UIMessage;

    const pending = extractPendingQuestion(pendingMsg, 'turn-1');
    expect(pending).toEqual({
      turnId: 'turn-1',
      toolCallId: 'q-1',
      allowPartialAnswers: true,
      questions: [{ id: 'db', question: 'Which DB?' }],
    });

    const answeredMsg = {
      id: 'm1',
      role: 'assistant',
      parts: [
        {
          type: 'tool-askUserQuestions',
          toolCallId: 'q-1',
          state: 'output-available',
          output: { action: 'answered', answers: { db: { optionIds: ['pg'] } } },
        },
      ],
    } as unknown as UIMessage;

    expect(
      extractAnsweredQuestionContinuation(answeredMsg, {
        pendingQuestionJson: pending,
      }),
    ).toEqual({
      toolCallId: 'q-1',
      output: { action: 'answered', answers: { db: { optionIds: ['pg'] } } },
    });
  });

  it('derives concise auto chat titles and builds context summary excluding active msg', () => {
    const longMsg = {
      id: 'u2',
      role: 'user',
      parts: [
        {
          type: 'text',
          text: 'Build a complete multi-tab Kanban workspace with drag and drop support',
        },
      ],
    } as unknown as UIMessage;
    const title = deriveAutoChatTitle(longMsg);
    expect(title?.endsWith('…')).toBe(true);
    expect(title?.length).toBeLessThanOrEqual(56);

    const rows: MessageRow[] = [
      {
        id: 'u1',
        chatId: 'c1',
        turnId: null,
        role: 'user',
        partsJson: [{ type: 'text', text: 'Create calculator' }],
        metadataJson: null,
        createdAt: new Date(),
      },
      {
        id: 'u2',
        chatId: 'c1',
        turnId: null,
        role: 'user',
        partsJson: [{ type: 'text', text: 'Ignore current' }],
        metadataJson: null,
        createdAt: new Date(),
      },
    ];
    const summary = buildPriorContextSummary(rows, 'u2');
    expect(summary).toContain('USER: Create calculator');
    expect(summary).not.toContain('Ignore current');
  });

  it('prepares inline image parts and materializes non-image files into /workspace/.attachments', async () => {
    const writeBinaryFile = vi.fn().mockResolvedValue(undefined);
    const jsonPayload = Buffer.from('{"hello":1}', 'utf8').toString('base64');

    const prompt = await prepareHarnessUserPrompt({
      workspaceDir: '/workspace',
      sandboxSession: { writeBinaryFile },
      priorContextPrefix: 'Prior context',
      parts: [
        { type: 'text', text: 'Check these attachments' },
        {
          type: 'file',
          url: 'data:image/png;base64,iVBORw0KGgo=',
          mediaType: 'image/png',
          filename: 'wireframe.png',
        },
        {
          type: 'file',
          url: `data:application/json;base64,${jsonPayload}`,
          mediaType: 'application/json',
          filename: '../../evil config.json',
        },
      ],
    });

    expect(writeBinaryFile).toHaveBeenCalledTimes(1);
    const call = writeBinaryFile.mock.calls[0]?.[0] as {
      path: string;
      content: Uint8Array;
    };
    expect(call.path).toMatch(/^\/workspace\/\.attachments\/\d+-evil_config\.json$/);
    expect(Buffer.from(call.content).toString('utf8')).toBe('{"hello":1}');

    expect(Array.isArray(prompt.content)).toBe(true);
    const parts = prompt.content as Array<{ type: string; text?: string; mediaType?: string }>;
    expect(parts[0]).toEqual({ type: 'text', text: 'Prior context' });
    expect(parts[1]).toEqual({ type: 'text', text: 'Check these attachments' });
    expect(parts[2]).toMatchObject({ type: 'image', mediaType: 'image/png' });
    expect(parts[3]?.type).toBe('text');
    expect(parts[3]?.text).toContain('evil_config.json');
  });
});
