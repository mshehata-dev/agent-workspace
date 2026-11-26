import { describe, expect, it } from 'vitest';
import {
  AnswerQuestionSchema,
  CreateChatSchema,
  DEFAULT_HARNESS,
  DEFAULT_MODEL,
  HARNESS_CATALOG,
  UpdateChatSchema,
  buildTurnUsage,
  calculateModelCostUsd,
  computeActiveDurationMs,
  formatActiveDuration,
  isValidModelForHarness,
} from './index.js';

describe('@agent-workspace/shared', () => {
  describe('harness catalog', () => {
    it('includes valid default harness and model', () => {
      expect(HARNESS_CATALOG[DEFAULT_HARNESS]).toBeDefined();
      expect(isValidModelForHarness(DEFAULT_HARNESS, DEFAULT_MODEL)).toBe(true);
      expect(isValidModelForHarness('claude-code', 'anthropic/claude-sonnet-5-5')).toBe(
        false,
      );
      expect(isValidModelForHarness('opencode', 'anthropic/claude-haiku-5-5')).toBe(
        true,
      );
    });
  });

  describe('Zod validation schemas', () => {
    it('trims chat titles and rejects blank titles or empty updates', () => {
      expect(CreateChatSchema.parse({ title: '  My App  ' }).title).toBe('My App');
      expect(() => CreateChatSchema.parse({ title: '   ' })).toThrow();
      expect(() => CreateChatSchema.parse({ defaultHarness: 'unknown' })).toThrow();
      expect(() => UpdateChatSchema.parse({})).toThrow();
      expect(UpdateChatSchema.parse({ title: 'Updated' }).title).toBe('Updated');
    });

    it('validates question answers with UUID turnId and default action', () => {
      const parsed = AnswerQuestionSchema.parse({
        turnId: '11111111-1111-4111-8111-111111111111',
        toolCallId: 'call_123',
        answers: { q1: { optionIds: ['ocean'] } },
      });
      expect(parsed.action).toBe('answered');
      expect(() =>
        AnswerQuestionSchema.parse({ turnId: 'not-a-uuid', toolCallId: 'c1' }),
      ).toThrow();
    });
  });

  describe('4-tier token pricing', () => {
    it('computes Sonnet 5.5 cost across input, cache write, cache read, and output', () => {
      const cost = calculateModelCostUsd({
        model: 'claude-sonnet-5-5',
        inputTokens: 1_000_000,
        cacheWriteTokens: 1_000_000,
        cacheReadTokens: 1_000_000,
        outputTokens: 1_000_000,
      });
      // $3 + $3.75 + $0.30 + $15 = $22.05
      expect(cost).toBe(22.05);
    });

    it('computes Haiku and Opus rates accurately including opencode prefixes', () => {
      const haiku = buildTurnUsage({
        model: 'anthropic/claude-haiku-5-5',
        inputTokens: 100_000,
        outputTokens: 20_000,
      });
      // (0.1 * $1) + (0.02 * $5) = $0.10 + $0.10 = $0.20
      expect(haiku.costUsd).toBe(0.2);
      expect(haiku.contextLimitTokens).toBe(200_000);

      const opus = calculateModelCostUsd({
        model: 'claude-opus-5-5',
        inputTokens: 100_000,
        outputTokens: 100_000,
      });
      // (0.1 * $5) + (0.1 * $25) = $0.50 + $2.50 = $3.00
      expect(opus).toBe(3);
    });
  });

  describe('active turn duration excluding question pause time', () => {
    it('subtracts pausedDurationMs and formats concisely', () => {
      const activeMs = computeActiveDurationMs({
        startedAt: '2026-11-26T10:00:00.000Z',
        endedAt: '2026-11-26T10:02:12.000Z', // 132s wall clock
        pausedDurationMs: 60_000, // 60s waiting on user answer
      });
      expect(activeMs).toBe(72_000);
      expect(formatActiveDuration(activeMs!)).toBe('1m 12s');
      expect(formatActiveDuration(8500)).toBe('9s');
      expect(formatActiveDuration(800)).toBe('0.8s');
      expect(
        computeActiveDurationMs({
          startedAt: '2026-11-26T10:00:00.000Z',
          endedAt: null,
          pausedDurationMs: 0,
        }),
      ).toBeNull();
    });
  });
});
