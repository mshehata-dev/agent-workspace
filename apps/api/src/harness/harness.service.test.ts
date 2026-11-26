import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { HARNESS_CATALOG } from '@agent-workspace/shared';
import type { HarnessAgent } from '@ai-sdk/harness/agent';
import { describe, expect, it, vi } from 'vitest';
import { AppModule } from '../app.module.js';
import { configureApp } from '../app.setup.js';
import { HarnessAuthService } from './harness-auth.service.js';
import { HarnessService, type HarnessSandboxSession } from './harness.service.js';

describe('HarnessAuthService & HarnessService', () => {
  it('validates Anthropic API key presence and rejects placeholder values', () => {
    const emptyAuth = new HarnessAuthService({ anthropicApiKey: '   ' });
    expect(emptyAuth.hasValidAnthropicKey()).toBe(false);
    expect(() => emptyAuth.getAuthEnvironment('claude-code')).toThrow(BadRequestException);

    const placeholderAuth = new HarnessAuthService({
      anthropicApiKey: 'sk-ant-replace-with-real-key',
    });
    expect(placeholderAuth.hasValidAnthropicKey()).toBe(false);
    expect(() => placeholderAuth.getAuthEnvironment('opencode')).toThrow(BadRequestException);

    const validAuth = new HarnessAuthService({ anthropicApiKey: '  sk-ant-api03-test-key  ' });
    expect(validAuth.hasValidAnthropicKey()).toBe(true);
    expect(validAuth.getAuthEnvironment('claude-code')).toEqual({
      ANTHROPIC_API_KEY: 'sk-ant-api03-test-key',
    });
  });

  it('builds HarnessAgent for both claude-code and opencode and rejects mismatched models', () => {
    const auth = new HarnessAuthService({ anthropicApiKey: 'sk-ant-api03-test-key' });
    const service = new HarnessService(auth);

    const catalog = service.getCatalog();
    expect(catalog.configured).toBe(true);
    expect(catalog.harnesses['claude-code'].models).toHaveLength(3);
    expect(catalog.harnesses.opencode.models).toHaveLength(3);

    const claudeAgent = service.createAgent({
      harnessId: 'claude-code',
      model: 'claude-sonnet-5-5',
    });
    expect(claudeAgent.id).toBe('workspace-claude-code');

    const openCodeAgent = service.createAgent({
      harnessId: 'opencode',
      model: 'anthropic/claude-haiku-5-5',
    });
    expect(openCodeAgent.id).toBe('workspace-opencode');

    expect(() =>
      service.createAgent({
        harnessId: 'claude-code',
        model: 'anthropic/claude-sonnet-5-5',
      }),
    ).toThrow(BadRequestException);
  });

  it('selects continueFrom, resumeFrom, or fresh session and falls back cleanly on resume failure', async () => {
    const auth = new HarnessAuthService({ anthropicApiKey: 'sk-ant-api03-test-key' });
    const service = new HarnessService(auth);
    const fakeSandbox = {} as HarnessSandboxSession;

    const createSession = vi.fn().mockResolvedValue({ sessionId: 'sess-1' });
    const fakeAgent = { createSession } as unknown as HarnessAgent;

    // 1. Continue turn takes precedence when harnessId and type match
    await service.createOrResumeSession({
      agent: fakeAgent,
      harnessId: 'claude-code',
      sandboxSession: fakeSandbox,
      existingSessionId: 'sess-1',
      continueFrom: { harnessId: 'claude-code', type: 'continue-turn', turnId: 't1' },
      resumeState: { harnessId: 'claude-code', type: 'resume-session' },
    });
    expect(createSession).toHaveBeenLastCalledWith({
      sessionId: 'sess-1',
      continueFrom: { harnessId: 'claude-code', type: 'continue-turn', turnId: 't1' },
      sandboxSession: fakeSandbox,
      abortSignal: undefined,
    });

    // 2. Harness mismatch ignores continueFrom/resumeState and creates fresh session
    await service.createOrResumeSession({
      agent: fakeAgent,
      harnessId: 'opencode',
      sandboxSession: fakeSandbox,
      existingSessionId: 'sess-1',
      continueFrom: { harnessId: 'claude-code', type: 'continue-turn' },
      resumeState: { harnessId: 'claude-code', type: 'resume-session' },
    });
    expect(createSession).toHaveBeenLastCalledWith({
      sandboxSession: fakeSandbox,
      abortSignal: undefined,
    });

    // 3. Stale resume error falls back cleanly to a fresh session
    createSession
      .mockRejectedValueOnce(new Error('Stale sandbox session'))
      .mockResolvedValueOnce({ sessionId: 'sess-fresh' });

    const recovered = await service.createOrResumeSession({
      agent: fakeAgent,
      harnessId: 'claude-code',
      sandboxSession: fakeSandbox,
      existingSessionId: 'sess-stale',
      resumeState: { harnessId: 'claude-code', type: 'resume-session' },
    });
    expect(createSession).toHaveBeenCalledTimes(4);
    expect(recovered).toEqual({ sessionId: 'sess-fresh' });
  });

  it('serves GET /api/harnesses over HTTP', async () => {
    const app = await NestFactory.create(AppModule, { logger: false });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    try {
      const address = app.getHttpServer().address() as { port: number };
      const res = await fetch(`http://127.0.0.1:${address.port}/api/harnesses`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        harnesses: typeof HARNESS_CATALOG;
        configured: boolean;
      };
      expect(Object.keys(body.harnesses)).toEqual(['claude-code', 'opencode']);
      expect(typeof body.configured).toBe('boolean');
    } finally {
      await app.close();
    }
  });
});
