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

  describe('token pricing tiers', () => {
    it('computes Sonnet 5.5 cost across input, 5m cache write, cache read, and output', () => {
      const cost = calculateModelCostUsd({
        model: 'claude-sonnet-5-5',
        inputTokens: 1_000_000,
        cacheWriteTokens: 1_000_000,
        cacheReadTokens: 1_000_000,
        outputTokens: 1_000_000,
      });
      // $2 + $2.50 + $0.10 + $10 = $14.60
      expect(cost).toBe(14.6);
    });

    it('computes Haiku <=100k and >100k prompt tiers accurately including opencode prefixes', () => {
      const haikuAtLimit = buildTurnUsage({
        model: 'anthropic/claude-haiku-5-5',
        inputTokens: 20_000,
        cacheReadTokens: 80_000,
        outputTokens: 20_000,
      });
      // Prompt = 100,000 <= 100,000 -> (0.02 * $0.10) + (0.08 * $0.01) + (0.02 * $0.50) = $0.0128
      expect(haikuAtLimit.costUsd).toBe(0.0128);
      expect(haikuAtLimit.contextLimitTokens).toBe(200_000);

      const haikuOverLimit = calculateModelCostUsd({
        model: 'claude-haiku-5-5',
        inputTokens: 20_001,
        cacheReadTokens: 80_000,
        cacheWriteTokens: 0,
        outputTokens: 20_000,
      });
      // Prompt = 100,001 > 100,000 -> (0.020001 * $0.50) + (0.08 * $0.05) + (0.02 * $2.50) = $0.0640005 -> 0.064001
      expect(haikuOverLimit).toBe(0.064001);
    });

    it('computes Opus 5.5, Fable 5.2, and 1h cache write rates accurately', () => {
      const opus = calculateModelCostUsd({
        model: 'claude-opus-5-5',
        inputTokens: 100_000,
        cacheWriteTokens: 100_000,
        cacheReadTokens: 100_000,
        outputTokens: 100_000,
      });
      // (0.1 * $4) + (0.1 * $5) + (0.1 * $0.20) + (0.1 * $20) = $2.92
      expect(opus).toBe(2.92);

      const fable = calculateModelCostUsd({
        model: 'claude-fable-5-2',
        inputTokens: 1_000_000,
        cacheWrite1hTokens: 1_000_000,
        cacheReadTokens: 1_000_000,
        outputTokens: 1_000_000,
      });
      // $8 + $16 + $0.20 + $40 = $64.20
      expect(fable).toBe(64.2);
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
