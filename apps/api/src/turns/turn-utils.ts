import {
  buildTurnUsage,
  calculateModelCostUsd,
  HarnessIdSchema,
  resolveModelPricing,
  type PendingAgentQuestion,
  type TurnUsage,
} from '@agent-workspace/shared';
import type { LanguageModelUsage, UIMessage } from 'ai';
import { z } from 'zod';
import type { MessageRow, TurnRow } from '../database/schema.js';

export const SendMessagesRequestSchema = z.object({
  id: z.string().optional(),
  messages: z.array(z.record(z.string(), z.unknown())).min(1),
  harness: HarnessIdSchema.optional(),
  model: z.string().trim().min(1).max(120).optional(),
  trigger: z.string().optional(),
  messageId: z.string().optional(),
});
export type SendMessagesRequest = z.infer<typeof SendMessagesRequestSchema>;

export function formatTurnErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const msg = (error as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.length > 0) return msg;
  }
  if (typeof error === 'string' && error.length > 0) return error;
  return fallback;
}

export function isPgUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const rec = error as { code?: unknown; cause?: unknown };
  if (rec.code === '23505') return true;
  if (rec.cause && typeof rec.cause === 'object') {
    return (rec.cause as { code?: unknown }).code === '23505';
  }
  return false;
}

/**
 * Finalizes unfinished tool invocations (`input-streaming` / `input-available`)
 * when a turn stops or fails so reloading never leaves phantom spinners in the UI.
 */
export function finalizeDanglingToolParts(
  parts: unknown[],
  errorText: string,
): unknown[] {
  return parts.map((rawPart) => {
    if (!rawPart || typeof rawPart !== 'object') return rawPart;
    const part = rawPart as Record<string, unknown>;
    const type = part['type'];
    const state = part['state'];
    const isToolPart =
      typeof type === 'string' && (type.startsWith('tool-') || type === 'dynamic-tool');
    if (!isToolPart) return rawPart;
    if (state !== 'input-streaming' && state !== 'input-available') return rawPart;

    return {
      ...part,
      state: 'output-error',
      errorText,
    };
  });
}

export function computeResumedPauseDurationMs(
  turn: Pick<TurnRow, 'pausedAt' | 'pausedDurationMs'>,
  now: Date = new Date(),
): number {
  const addedPauseMs = turn.pausedAt
    ? Math.max(0, now.getTime() - turn.pausedAt.getTime())
    : 0;
  return Math.max(0, turn.pausedDurationMs) + addedPauseMs;
}

interface NormalizedStepCounts {
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
}

function extractNormalizedTokenCounts(
  usage: LanguageModelUsage | null | undefined,
): NormalizedStepCounts | null {
  if (!usage) return null;
  const cacheReadTokens = Math.max(0, usage.inputTokenDetails?.cacheReadTokens ?? 0);
  const cacheWriteTokens = Math.max(0, usage.inputTokenDetails?.cacheWriteTokens ?? 0);
  const totalInputTokens = Math.max(0, usage.inputTokens ?? 0);
  // AI SDK LanguageModelUsage reports total input tokens including cache read/write,
  // while uncached input tokens belong in inputTokenDetails.noCacheTokens.
  const inputTokens = Math.max(
    0,
    usage.inputTokenDetails?.noCacheTokens ??
      Math.max(0, totalInputTokens - cacheReadTokens - cacheWriteTokens),
  );
  const outputTokens = Math.max(0, usage.outputTokens ?? 0);

  return { inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens };
}

export function buildNormalizedTurnUsage(
  model: string,
  usage: LanguageModelUsage | null | undefined,
): TurnUsage | null {
  const counts = extractNormalizedTokenCounts(usage);
  if (!counts) return null;

  return buildTurnUsage({
    model,
    ...counts,
  });
}

/**
 * Computes turn usage across individual model steps when available so per-request
 * thresholds (such as Haiku 5.5's >100k prompt tier) evaluate per step rather than
 * on cumulative multi-step token sums, while keeping `totalUsage` authoritative.
 */
export function buildNormalizedTurnUsageFromSteps(
  model: string,
  totalUsage: LanguageModelUsage | null | undefined,
  steps?: ReadonlyArray<{ usage?: LanguageModelUsage | null }>,
): TurnUsage | null {
  const total = extractNormalizedTokenCounts(totalUsage);
  if (!total) return null;

  const nonZeroSteps = (steps ?? [])
    .map((step) => extractNormalizedTokenCounts(step?.usage))
    .filter(
      (step): step is NormalizedStepCounts =>
        step != null &&
        step.inputTokens + step.cacheReadTokens + step.cacheWriteTokens + step.outputTokens > 0,
    );

  if (nonZeroSteps.length <= 1) {
    return buildTurnUsage({ model, ...total });
  }

  const summedSteps = nonZeroSteps.reduce(
    (acc, step) => ({
      inputTokens: acc.inputTokens + step.inputTokens,
      cacheReadTokens: acc.cacheReadTokens + step.cacheReadTokens,
      cacheWriteTokens: acc.cacheWriteTokens + step.cacheWriteTokens,
      outputTokens: acc.outputTokens + step.outputTokens,
    }),
    { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
  );

  const stepsExceedTotal =
    summedSteps.inputTokens > total.inputTokens ||
    summedSteps.cacheReadTokens > total.cacheReadTokens ||
    summedSteps.cacheWriteTokens > total.cacheWriteTokens ||
    summedSteps.outputTokens > total.outputTokens;
  if (stepsExceedTotal) {
    return buildTurnUsage({ model, ...total });
  }

  const remainder: NormalizedStepCounts = {
    inputTokens: total.inputTokens - summedSteps.inputTokens,
    cacheReadTokens: total.cacheReadTokens - summedSteps.cacheReadTokens,
    cacheWriteTokens: total.cacheWriteTokens - summedSteps.cacheWriteTokens,
    outputTokens: total.outputTokens - summedSteps.outputTokens,
  };
  const hasRemainder =
    remainder.inputTokens +
      remainder.cacheReadTokens +
      remainder.cacheWriteTokens +
      remainder.outputTokens >
    0;

  const pricedSegments = hasRemainder ? [...nonZeroSteps, remainder] : nonZeroSteps;
  const costUsd =
    Math.round(
      pricedSegments.reduce(
        (sum, segment) => sum + calculateModelCostUsd({ model, ...segment }),
        0,
      ) * 1_000_000,
    ) / 1_000_000;

  const lastStep = nonZeroSteps[nonZeroSteps.length - 1]!;
  const lastStepPromptTokens =
    lastStep.inputTokens + lastStep.cacheReadTokens + lastStep.cacheWriteTokens;
  const lastStepContextUsed = lastStepPromptTokens + lastStep.outputTokens;
  const rates = resolveModelPricing(model, lastStepPromptTokens);

  return {
    inputTokens: total.inputTokens,
    cacheReadTokens: total.cacheReadTokens,
    cacheWriteTokens: total.cacheWriteTokens,
    outputTokens: total.outputTokens,
    costUsd,
    contextUsedTokens: lastStepContextUsed,
    contextLimitTokens: rates.contextLimitTokens,
    byModel: [
      {
        model,
        inputTokens: total.inputTokens,
        cacheReadTokens: total.cacheReadTokens,
        cacheWriteTokens: total.cacheWriteTokens,
        outputTokens: total.outputTokens,
        costUsd,
      },
    ],
  };
}

/** Sums token counts and USD costs across pause/continue segments of one turn. */
export function mergeTurnUsage(
  previous: TurnUsage | null | undefined,
  current: TurnUsage | null | undefined,
  fallbackModel?: string,
): TurnUsage | null {
  if (!previous) return current ?? null;
  if (!current) return previous;

  const inputTokens = previous.inputTokens + current.inputTokens;
  const outputTokens = previous.outputTokens + current.outputTokens;
  const cacheReadTokens = previous.cacheReadTokens + current.cacheReadTokens;
  const cacheWriteTokens = previous.cacheWriteTokens + current.cacheWriteTokens;
  const costUsd = Math.round((previous.costUsd + current.costUsd) * 1_000_000) / 1_000_000;

  const byModelMap = new Map<
    string,
    NonNullable<TurnUsage['byModel']>[number]
  >();
  for (const list of [previous.byModel ?? [], current.byModel ?? []]) {
    for (const entry of list) {
      const existing = byModelMap.get(entry.model);
      if (existing) {
        byModelMap.set(entry.model, {
          model: entry.model,
          inputTokens: existing.inputTokens + entry.inputTokens,
          cacheReadTokens: existing.cacheReadTokens + entry.cacheReadTokens,
          cacheWriteTokens: existing.cacheWriteTokens + entry.cacheWriteTokens,
          outputTokens: existing.outputTokens + entry.outputTokens,
          costUsd: Math.round((existing.costUsd + entry.costUsd) * 1_000_000) / 1_000_000,
        });
      } else {
        byModelMap.set(entry.model, { ...entry });
      }
    }
  }

  const contextLimitTokens =
    current.contextLimitTokens ??
    previous.contextLimitTokens ??
    (fallbackModel ? resolveModelPricing(fallbackModel).contextLimitTokens : undefined);

  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    costUsd,
    contextUsedTokens:
      current.contextUsedTokens ??
      inputTokens + cacheWriteTokens + cacheReadTokens + outputTokens,
    ...(contextLimitTokens !== undefined ? { contextLimitTokens } : {}),
    ...(byModelMap.size > 0 ? { byModel: Array.from(byModelMap.values()) } : {}),
  };
}

export function extractPendingQuestion(
  responseMessage: UIMessage,
  turnId: string,
): PendingAgentQuestion | null {
  const parts = responseMessage.parts ?? [];
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i] as Record<string, unknown>;
    if (
      part?.['type'] === 'tool-askUserQuestions' &&
      part['state'] === 'input-available' &&
      typeof part['toolCallId'] === 'string' &&
      part['input'] &&
      typeof part['input'] === 'object'
    ) {
      const input = part['input'] as Record<string, unknown>;
      const rawQuestions = Array.isArray(input['questions']) ? input['questions'] : [];
      if (rawQuestions.length === 0) continue;

      return {
        turnId,
        toolCallId: part['toolCallId'],
        allowPartialAnswers: Boolean(input['allowPartialAnswers']),
        questions: rawQuestions as PendingAgentQuestion['questions'],
      };
    }
  }
  return null;
}

export function extractAnsweredQuestionContinuation(
  assistantMessage: UIMessage,
  turn: Pick<TurnRow, 'pendingQuestionJson'>,
): { toolCallId: string; output: unknown } | null {
  const targetToolCallId = turn.pendingQuestionJson?.toolCallId;
  const parts = assistantMessage.parts ?? [];
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i] as Record<string, unknown>;
    if (
      part?.['type'] === 'tool-askUserQuestions' &&
      part['state'] === 'output-available' &&
      typeof part['toolCallId'] === 'string' &&
      (!targetToolCallId || part['toolCallId'] === targetToolCallId)
    ) {
      return {
        toolCallId: part['toolCallId'],
        output: part['output'],
      };
    }
  }
  return null;
}

export function deriveAutoChatTitle(userMessage: UIMessage): string | null {
  const firstText = (userMessage.parts ?? [])
    .map((p) => {
      const rec = p as Record<string, unknown>;
      return rec['type'] === 'text' && typeof rec['text'] === 'string'
        ? rec['text']
        : '';
    })
    .join(' ')
    .trim()
    .replace(/\s+/g, ' ');

  if (!firstText) return null;
  return firstText.length > 56 ? `${firstText.slice(0, 55).trimEnd()}…` : firstText;
}

export function buildPriorContextSummary(
  priorDbMessages: MessageRow[],
  currentUserMsgId: string,
): string | undefined {
  const lines: string[] = [];
  for (const msg of priorDbMessages) {
    if (msg.id === currentUserMsgId) continue;
    const textParts = (msg.partsJson ?? [])
      .map((p) => {
        const rec = p as Record<string, unknown>;
        return rec['type'] === 'text' && typeof rec['text'] === 'string'
          ? rec['text']
          : '';
      })
      .filter((t) => t.length > 0)
      .join('\n');
    if (textParts) {
      lines.push(`${msg.role.toUpperCase()}: ${textParts.slice(0, 1200)}`);
    }
  }

  if (lines.length === 0) return undefined;
  return [
    '[Resuming conversation in workspace after session switch/restart. Earlier conversation summary:]',
    ...lines.slice(-12),
    '[End of earlier summary. Now handle the new user request below:]',
  ].join('\n');
}
