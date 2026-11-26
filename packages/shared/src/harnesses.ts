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
  /** USD per 1M cache creation (write) tokens */
  cacheWriteUsdPerMillion: number;
  /** USD per 1M cache read tokens */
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
        id: 'claude-sonnet-5-5',
        label: 'Claude Sonnet 5.5',
        harness: 'claude-code',
        contextLimitTokens: 200_000,
      },
      {
        id: 'claude-haiku-5-5',
        label: 'Claude Haiku 5.5',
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
        id: 'anthropic/claude-sonnet-5-5',
        label: 'Claude Sonnet 5.5',
        harness: 'opencode',
        contextLimitTokens: 200_000,
      },
      {
        id: 'anthropic/claude-haiku-5-5',
        label: 'Claude Haiku 5.5',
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
export const DEFAULT_MODEL = 'claude-sonnet-5-5';

const SONNET_RATES: ModelPricingRates = {
  inputUsdPerMillion: 3,
  cacheWriteUsdPerMillion: 3.75,
  cacheReadUsdPerMillion: 0.3,
  outputUsdPerMillion: 15,
  contextLimitTokens: 200_000,
};

const HAIKU_RATES: ModelPricingRates = {
  inputUsdPerMillion: 1,
  cacheWriteUsdPerMillion: 1.25,
  cacheReadUsdPerMillion: 0.1,
  outputUsdPerMillion: 5,
  contextLimitTokens: 200_000,
};

const OPUS_RATES: ModelPricingRates = {
  inputUsdPerMillion: 5,
  cacheWriteUsdPerMillion: 6.25,
  cacheReadUsdPerMillion: 0.5,
  outputUsdPerMillion: 25,
  contextLimitTokens: 200_000,
};

export function resolveModelPricing(modelId: string): ModelPricingRates {
  const lower = modelId.toLowerCase();
  if (lower.includes('haiku')) return HAIKU_RATES;
  if (lower.includes('opus')) return OPUS_RATES;
  return SONNET_RATES;
}

export function isValidModelForHarness(
  harness: HarnessId,
  modelId: string,
): boolean {
  return HARNESS_CATALOG[harness].models.some((m) => m.id === modelId);
}
