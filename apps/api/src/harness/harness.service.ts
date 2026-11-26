import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import {
  HARNESS_CATALOG,
  isValidModelForHarness,
  type HarnessId,
} from '@agent-workspace/shared';
import {
  HarnessAgent,
  type HarnessAgentAdapter,
  type HarnessAgentContinueTurnState,
  type HarnessAgentResumeSessionState,
  type HarnessAgentSession,
} from '@ai-sdk/harness/agent';
import { createClaudeCode } from '@ai-sdk/harness-claude-code';
import { createOpenCode } from '@ai-sdk/harness-opencode';
import { env } from '../config/env.js';
import { HarnessAuthService } from './harness-auth.service.js';

export type HarnessSandboxSession = NonNullable<
  NonNullable<Parameters<HarnessAgent['createSession']>[0]>['sandboxSession']
>;

const WORKSPACE_INSTRUCTIONS = [
  'You are a senior coding agent operating inside an isolated Linux sandbox.',
  `Your project root is ${env.SANDBOX_WORKSPACE_DIR}. Keep all project files inside ${env.SANDBOX_WORKSPACE_DIR}.`,
  'Node.js 24, pnpm, git, python3, and ripgrep are available.',
  `When building a web application, configure and start its dev server bound to 0.0.0.0 on port ${env.SANDBOX_DEV_PORT} (for example: vite --host 0.0.0.0 --port ${env.SANDBOX_DEV_PORT}) so the live preview panel can render it.`,
  'When responding to the user, speak in plain product language: never mention internal port numbers (such as 8080), IP addresses (0.0.0.0 or 127.0.0.1), container or sandbox names, temporary paths, or shell commands — refer only to project files and the Live Preview panel.',
  'If an important product or architecture requirement is ambiguous, ask the user before making big assumptions.',
].join(' ');

/**
 * Multi-harness adapter registry (`claude-code`, `opencode`), model validator,
 * and session creation/resume coordinator.
 */
@Injectable()
export class HarnessService {
  private readonly logger = new Logger(HarnessService.name);

  constructor(
    @Inject(HarnessAuthService) private readonly authService: HarnessAuthService,
  ) {}

  getCatalog() {
    return {
      harnesses: HARNESS_CATALOG,
      configured: this.authService.hasValidAnthropicKey(),
    };
  }

  createAgent(params: { harnessId: HarnessId; model: string }): HarnessAgent {
    if (!isValidModelForHarness(params.harnessId, params.model)) {
      throw new BadRequestException(
        `Model "${params.model}" is not supported by harness "${params.harnessId}"`,
      );
    }

    const adapter = this.buildAdapter(params.harnessId);
    return new HarnessAgent({
      id: `workspace-${params.harnessId}`,
      harness: adapter,
      model: params.model,
      permissionMode: 'allow-all',
      sandboxConfig: {
        // Keep both harnesses operating directly in the workspace root so
        // switching harnesses or restarting dev servers sees identical files.
        workDir: '.',
      },
      instructions: WORKSPACE_INSTRUCTIONS,
    });
  }

  async createOrResumeSession(params: {
    agent: HarnessAgent;
    harnessId: HarnessId;
    sandboxSession: HarnessSandboxSession;
    existingSessionId?: string | null;
    resumeState?: Record<string, unknown> | null;
    continueFrom?: Record<string, unknown> | null;
    abortSignal?: AbortSignal;
  }): Promise<HarnessAgentSession> {
    const canContinue =
      params.continueFrom &&
      params.continueFrom['harnessId'] === params.harnessId &&
      params.continueFrom['type'] === 'continue-turn';

    if (canContinue && params.existingSessionId) {
      return params.agent.createSession({
        sessionId: params.existingSessionId,
        continueFrom: params.continueFrom as unknown as HarnessAgentContinueTurnState,
        sandboxSession: params.sandboxSession,
        abortSignal: params.abortSignal,
      });
    }

    const canResume =
      params.resumeState &&
      params.resumeState['harnessId'] === params.harnessId &&
      params.resumeState['type'] === 'resume-session';

    if (canResume && params.existingSessionId) {
      try {
        return await params.agent.createSession({
          sessionId: params.existingSessionId,
          resumeFrom: params.resumeState as unknown as HarnessAgentResumeSessionState,
          sandboxSession: params.sandboxSession,
          abortSignal: params.abortSignal,
        });
      } catch (error) {
        this.logger.warn(
          `Failed to resume ${params.harnessId} session ${params.existingSessionId}; starting fresh session (${error instanceof Error ? error.message : String(error)})`,
        );
      }
    }

    return params.agent.createSession({
      sandboxSession: params.sandboxSession,
      abortSignal: params.abortSignal,
    });
  }

  private buildAdapter(harnessId: HarnessId): HarnessAgentAdapter {
    const authEnv = this.authService.getAuthEnvironment(harnessId);

    switch (harnessId) {
      case 'claude-code':
        return createClaudeCode({
          auth: authEnv,
          thinking: { type: 'adaptive', display: 'summarized' },
        }) as unknown as HarnessAgentAdapter;
      case 'opencode':
        return createOpenCode({
          auth: authEnv,
        }) as unknown as HarnessAgentAdapter;
      default: {
        const exhaustive: never = harnessId;
        throw new BadRequestException(`Unsupported harness: ${String(exhaustive)}`);
      }
    }
  }
}
