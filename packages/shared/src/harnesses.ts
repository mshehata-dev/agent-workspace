export const HARNESS_IDS = ['claude-code', 'opencode'] as const;
export type HarnessId = (typeof HARNESS_IDS)[number];

export interface ModelOption {
  id: string;
  label: string;
  harness: HarnessId;
  contextLimitTokens: number;
}

export interface ModelPricingRates {
  /** USD per 1M uncached input tokens */
  inputUsdPerMillion: number;
  /** USD per 1M 5-minute prompt cache creation (write) tokens */
  cacheWriteUsdPerMillion: number;
  /** USD per 1M 1-hour prompt cache creation (write) tokens */
  cacheWrite1hUsdPerMillion: number;
  /** USD per 1M cache read (hit and refresh) tokens */
  cacheReadUsdPerMillion: number;
  /** USD per 1M output tokens */
  outputUsdPerMillion: number;
  contextLimitTokens: number;
}

export const HARNESS_CATALOG: Record<
  HarnessId,
  {
    id: HarnessId;
    label: string;
    description: string;
    models: ModelOption[];
  }
> = {
  'claude-code': {
    id: 'claude-code',
    label: 'Claude Code',
    description: 'Anthropic Claude Agent SDK coding harness',
    models: [
      {
        id: 'claude-haiku-5-5',
        label: 'Claude Haiku 5.5',
        harness: 'claude-code',
        contextLimitTokens: 200_000,
      },
      {
        id: 'claude-sonnet-5-5',
        label: 'Claude Sonnet 5.5',
        harness: 'claude-code',
        contextLimitTokens: 200_000,
      },
      {
        id: 'claude-opus-5-5',
        label: 'Claude Opus 5.5',
        harness: 'claude-code',
        contextLimitTokens: 200_000,
      },
    ],
  },
  opencode: {
    id: 'opencode',
    label: 'OpenCode',
    description: 'OpenCode multi-model terminal coding harness',
    models: [
      {
        id: 'anthropic/claude-haiku-5-5',
        label: 'Claude Haiku 5.5',
        harness: 'opencode',
        contextLimitTokens: 200_000,
      },
      {
        id: 'anthropic/claude-sonnet-5-5',
        label: 'Claude Sonnet 5.5',
        harness: 'opencode',
        contextLimitTokens: 200_000,
      },
      {
        id: 'anthropic/claude-opus-5-5',
        label: 'Claude Opus 5.5',
        harness: 'opencode',
        contextLimitTokens: 200_000,
      },
    ],
  },
};

export const DEFAULT_HARNESS: HarnessId = 'claude-code';
export const DEFAULT_MODEL = 'claude-haiku-5-5';

const SONNET_RATES: ModelPricingRates = {
  inputUsdPerMillion: 2,
  cacheWriteUsdPerMillion: 2.5,
  cacheWrite1hUsdPerMillion: 4,
  cacheReadUsdPerMillion: 0.1,
  outputUsdPerMillion: 10,
  contextLimitTokens: 200_000,
};

const HAIKU_LONG_CONTEXT_THRESHOLD_TOKENS = 100_000;

const HAIKU_STANDARD_RATES: ModelPricingRates = {
  inputUsdPerMillion: 0.1,
  cacheWriteUsdPerMillion: 0.125,
  cacheWrite1hUsdPerMillion: 0.2,
  cacheReadUsdPerMillion: 0.01,
  outputUsdPerMillion: 0.5,
  contextLimitTokens: 200_000,
};

const HAIKU_LONG_CONTEXT_RATES: ModelPricingRates = {
  inputUsdPerMillion: 0.5,
  cacheWriteUsdPerMillion: 0.625,
  cacheWrite1hUsdPerMillion: 1,
  cacheReadUsdPerMillion: 0.05,
  outputUsdPerMillion: 2.5,
  contextLimitTokens: 200_000,
};

const OPUS_RATES: ModelPricingRates = {
  inputUsdPerMillion: 4,
  cacheWriteUsdPerMillion: 5,
  cacheWrite1hUsdPerMillion: 8,
  cacheReadUsdPerMillion: 0.2,
  outputUsdPerMillion: 20,
  contextLimitTokens: 200_000,
};

const FABLE_RATES: ModelPricingRates = {
  inputUsdPerMillion: 8,
  cacheWriteUsdPerMillion: 10,
  cacheWrite1hUsdPerMillion: 16,
  cacheReadUsdPerMillion: 0.2,
  outputUsdPerMillion: 40,
  contextLimitTokens: 200_000,
};

export function resolveModelPricing(
  modelId: string,
  promptTokens = 0,
): ModelPricingRates {
  const lower = modelId.toLowerCase();
  if (lower.includes('haiku')) {
    return promptTokens > HAIKU_LONG_CONTEXT_THRESHOLD_TOKENS
      ? HAIKU_LONG_CONTEXT_RATES
      : HAIKU_STANDARD_RATES;
  }
  if (lower.includes('opus')) return OPUS_RATES;
  if (lower.includes('fable')) return FABLE_RATES;
  return SONNET_RATES;
}

export function isValidModelForHarness(
  harness: HarnessId,
  modelId: string,
): boolean {
  return HARNESS_CATALOG[harness].models.some((m) => m.id === modelId);
}
