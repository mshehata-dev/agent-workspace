import { resolveModelPricing } from './harnesses.js';
import type { TurnModelUsage, TurnUsage } from './types.js';

export interface TokenCountInput {
  model: string;
  inputTokens: number;
  /** 5-minute cache creation tokens (default TTL when 1h breakdown is absent). */
  cacheWriteTokens?: number;
  /** Optional separate 1-hour cache creation tokens. */
  cacheWrite1hTokens?: number;
  cacheReadTokens?: number;
  outputTokens: number;
}

const ONE_MILLION = 1_000_000;

/**
 * Computes USD cost for one model call using Anthropic's public pricing tiers,
 * including Haiku 5.5's >100k per-prompt long-context tier.
 */
export function calculateModelCostUsd(counts: TokenCountInput): number {
  const input = Math.max(0, counts.inputTokens);
  const cacheWrite5m = Math.max(0, counts.cacheWriteTokens ?? 0);
  const cacheWrite1h = Math.max(0, counts.cacheWrite1hTokens ?? 0);
  const cacheRead = Math.max(0, counts.cacheReadTokens ?? 0);
  const output = Math.max(0, counts.outputTokens);
  const promptTokens = input + cacheWrite5m + cacheWrite1h + cacheRead;
  const rates = resolveModelPricing(counts.model, promptTokens);

  const raw =
    (input * rates.inputUsdPerMillion +
      cacheWrite5m * rates.cacheWriteUsdPerMillion +
      cacheWrite1h * rates.cacheWrite1hUsdPerMillion +
      cacheRead * rates.cacheReadUsdPerMillion +
      output * rates.outputUsdPerMillion) /
    ONE_MILLION;

  return Math.round(raw * 1_000_000) / 1_000_000;
}

/** Builds a normalized `TurnUsage` summary from raw token counts. */
export function buildTurnUsage(counts: TokenCountInput): TurnUsage {
  const inputTokens = Math.max(0, counts.inputTokens);
  const cacheWrite5m = Math.max(0, counts.cacheWriteTokens ?? 0);
  const cacheWrite1h = Math.max(0, counts.cacheWrite1hTokens ?? 0);
  const cacheWriteTokens = cacheWrite5m + cacheWrite1h;
  const cacheReadTokens = Math.max(0, counts.cacheReadTokens ?? 0);
  const outputTokens = Math.max(0, counts.outputTokens);
  const promptTokens = inputTokens + cacheWriteTokens + cacheReadTokens;
  const rates = resolveModelPricing(counts.model, promptTokens);
  const costUsd = calculateModelCostUsd(counts);

  const entry: TurnModelUsage = {
    model: counts.model,
    inputTokens,
    cacheWriteTokens,
    cacheReadTokens,
    outputTokens,
    costUsd,
  };

  return {
    inputTokens,
    cacheWriteTokens,
    cacheReadTokens,
    outputTokens,
    costUsd,
    contextUsedTokens: inputTokens + cacheWriteTokens + cacheReadTokens + outputTokens,
    contextLimitTokens: rates.contextLimitTokens,
    byModel: [entry],
  };
}

/**
 * Computes active agent execution duration in milliseconds,
 * strictly excluding user question wait time (`pausedDurationMs`).
 */
export function computeActiveDurationMs(params: {
  startedAt: Date | string;
  endedAt: Date | string | null;
  pausedDurationMs: number;
}): number | null {
  if (!params.endedAt) return null;
  const startMs =
    params.startedAt instanceof Date
      ? params.startedAt.getTime()
      : Date.parse(params.startedAt);
  const endMs =
    params.endedAt instanceof Date
      ? params.endedAt.getTime()
      : Date.parse(params.endedAt);

  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return null;
  }

  return Math.max(0, endMs - startMs - Math.max(0, params.pausedDurationMs));
}

/** Formats milliseconds into concise human durations (e.g. `1m 12s`, `8s`, `0.8s`). */
export function formatActiveDuration(durationMs: number): string {
  const clamped = Math.max(0, durationMs);
  if (clamped < 1000) {
    return `${(clamped / 1000).toFixed(1)}s`;
  }
  const totalSeconds = Math.round(clamped / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) {
    return `${seconds}s`;
  }
  return `${minutes}m ${seconds}s`;
}
