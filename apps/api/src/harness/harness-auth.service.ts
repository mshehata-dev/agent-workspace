import { BadRequestException, Inject, Injectable, Optional } from '@nestjs/common';
import type { HarnessId } from '@agent-workspace/shared';
import { env } from '../config/env.js';

const PLACEHOLDER_PREFIX = 'sk-ant-replace';

export const HARNESS_AUTH_CONFIG = Symbol('HARNESS_AUTH_CONFIG');

export interface HarnessAuthConfig {
  anthropicApiKey: string;
}

/**
 * Isolated credential boundary for coding agent harnesses.
 *
 * Baseline validates host credentials and supplies auth env vars to the harness
 * adapter. The Credential Broker stretch goal swaps this service to issue scoped
 * short-lived tokens backed by a host proxy so raw API keys never enter sandboxes.
 */
@Injectable()
export class HarnessAuthService {
  private readonly anthropicApiKey: string;

  constructor(
    @Optional() @Inject(HARNESS_AUTH_CONFIG) config?: HarnessAuthConfig,
  ) {
    this.anthropicApiKey = (config?.anthropicApiKey ?? env.ANTHROPIC_API_KEY).trim();
  }

  hasValidAnthropicKey(): boolean {
    return (
      this.anthropicApiKey.length > 0 &&
      !this.anthropicApiKey.startsWith(PLACEHOLDER_PREFIX)
    );
  }

  validateCredentialsForHarness(harnessId: HarnessId): void {
    if (!this.hasValidAnthropicKey()) {
      throw new BadRequestException(
        `ANTHROPIC_API_KEY is not configured for harness "${harnessId}". Set a valid key in .env and restart the API.`,
      );
    }
  }

  getAuthEnvironment(harnessId: HarnessId): Record<string, string> {
    this.validateCredentialsForHarness(harnessId);
    return {
      ANTHROPIC_API_KEY: this.anthropicApiKey,
    };
  }
}
