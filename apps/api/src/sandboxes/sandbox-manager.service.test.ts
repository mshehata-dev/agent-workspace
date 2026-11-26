import 'reflect-metadata';
import { BadRequestException, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { ChatSummaryDto } from '@agent-workspace/shared';
import type { Sandbox } from '@alibaba-group/opensandbox';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../app.module.js';
import { configureApp } from '../app.setup.js';
import { ChatLifecycleService } from '../chats/chat-lifecycle.service.js';
import { DatabaseService } from '../database/database.service.js';
import { chats, sandboxes } from '../database/schema.js';
import { SandboxManager } from './sandbox-manager.service.js';
import { SANDBOX_RUNTIME, type SandboxRuntimeClient } from './sandbox-runtime.js';
import { decodeWorkspaceFileContent, sanitizeWorkspacePath } from './workspace-paths.js';

function createFakeSandbox(id: string, healthy = true) {
  const kill = vi.fn().mockResolvedValue(undefined);
  const close = vi.fn().mockResolvedValue(undefined);
  const isHealthy = vi.fn().mockResolvedValue(healthy);
  const sandbox = {
    id,
    isHealthy,
    kill,
    close,
    files: {
      readBytes: vi.fn(),
      createDirectories: vi.fn(),
      writeFiles: vi.fn(),
      readFile: vi.fn(),
      readBytesStream: vi.fn(),
      getFileInfo: vi.fn(),
      listDirectory: vi.fn(),
      deleteFiles: vi.fn(),
    },
    commands: {
      run: vi.fn(),
      interrupt: vi.fn(),
    },
    getEndpoint: vi.fn().mockResolvedValue({
      endpoint: `localhost:8090/proxy/${id}/8080`,
    }),
  } as unknown as Sandbox;

  return { sandbox, kill, close, isHealthy };
}

describe('Workspace path security & decoding', () => {
  it('blocks directory traversal and empty paths', () => {
    expect(sanitizeWorkspacePath('/workspace', '/src/App.tsx')).toEqual({
      absolutePath: '/workspace/src/App.tsx',
      relativePath: 'src/App.tsx',
    });

    expect(() => sanitizeWorkspacePath('/workspace', '../etc/passwd')).toThrow(
      BadRequestException,
    );
    expect(() => sanitizeWorkspacePath('/workspace', 'src/../../etc/hosts')).toThrow(
      BadRequestException,
    );
    expect(() => sanitizeWorkspacePath('/workspace', '   ')).toThrow(BadRequestException);
  });

  it('detects binary files and truncates large UTF-8 text cleanly', () => {
    const binary = decodeWorkspaceFileContent(
      'logo.png',
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]),
    );
    expect(binary).toEqual({
      path: 'logo.png',
      content: '',
      size: 6,
      isBinary: true,
    });

    const large = decodeWorkspaceFileContent(
      'big.log',
      new TextEncoder().encode('abcdefghij'),
      4,
    );
    expect(large.isBinary).toBe(false);
    expect(large.size).toBe(10);
    expect(large.content).toContain('abcd');
    expect(large.content).toContain('[truncated at 4 bytes]');
  });
});

describe('SandboxManager lifecycle, concurrency, and crash detection', () => {
  let app: INestApplication;
  let database: DatabaseService;
  let baseUrl = '';
  const createdChatIds = new Set<string>();

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address() as { port: number };
    baseUrl = `http://127.0.0.1:${address.port}/api`;
    database = app.get(DatabaseService);
  });

  afterEach(async () => {
    for (const chatId of createdChatIds) {
      await database.db.delete(chats).where(eq(chats.id, chatId));
    }
    createdChatIds.clear();
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('deduplicates concurrent acquire(), supports abortSignal, and detects dead containers', async () => {
    const createChatRes = await fetch(`${baseUrl}/chats`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Sandbox Lifecycle Test' }),
    });
    const chat = (await createChatRes.json()) as ChatSummaryDto;
    createdChatIds.add(chat.id);

    let healthFlag = true;
    const mockSbx = createFakeSandbox('sbx-dedup-1', true);
    (mockSbx.isHealthy as ReturnType<typeof vi.fn>).mockImplementation(async () => healthFlag);

    let resolveCreate!: (value: Sandbox) => void;
    const runtime: SandboxRuntimeClient = {
      createSandbox: vi.fn(
        () =>
          new Promise<Sandbox>((resolve) => {
            resolveCreate = resolve;
          }),
      ),
      connectSandbox: vi.fn().mockResolvedValue(mockSbx.sandbox),
      killSandbox: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    };

    const manager = new SandboxManager(database, new ChatLifecycleService(), runtime);

    // Caller #1 aborts while provisioning is still in flight
    const abortController = new AbortController();
    const p1 = manager.acquire(chat.id, abortController.signal);
    const p2 = manager.acquire(chat.id);

    // Wait microtask for createSandbox to be invoked once
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(runtime.createSandbox).toHaveBeenCalledTimes(1);

    abortController.abort();
    await expect(p1).rejects.toMatchObject({ name: 'AbortError' });

    // Caller #2 still receives the single deduplicated sandbox cleanly
    resolveCreate(mockSbx.sandbox);
    const acquired = await p2;
    expect(acquired.record.containerId).toBe('sbx-dedup-1');
    expect(acquired.record.status).toBe('ready');

    // Edge Case D: simulate `docker kill` (container dies)
    healthFlag = false;
    const statusAfterCrash = await manager.getStatus(chat.id);
    expect(statusAfterCrash?.status).toBe('error');
    expect(statusAfterCrash?.errorMessage).toContain('exited unexpectedly');
    expect(statusAfterCrash?.agentSessionId).toBeNull();
  });

  it('fences late Sandbox.create() completion when destroyByChatId runs concurrently', async () => {
    const createChatRes = await fetch(`${baseUrl}/chats`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Epoch Fence Test' }),
    });
    const chat = (await createChatRes.json()) as ChatSummaryDto;
    createdChatIds.add(chat.id);

    const lateSbx = createFakeSandbox('sbx-late-orphan', true);
    let resolveLateCreate!: (value: Sandbox) => void;
    const runtime: SandboxRuntimeClient = {
      createSandbox: vi.fn(
        () =>
          new Promise<Sandbox>((resolve) => {
            resolveLateCreate = resolve;
          }),
      ),
      connectSandbox: vi.fn(),
      killSandbox: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    };

    const lifecycle = new ChatLifecycleService();
    const manager = new SandboxManager(database, lifecycle, runtime);
    manager.onModuleInit();

    const acquirePromise = manager.acquire(chat.id);
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Start chat deletion while Sandbox.create is still blocked
    const destroyPromise = lifecycle.beforeChatDelete(chat.id);
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Late container appears — epoch fence must immediately kill & close it!
    resolveLateCreate(lateSbx.sandbox);

    await expect(acquirePromise).rejects.toMatchObject({ name: 'AbortError' });
    await destroyPromise;

    expect(lateSbx.kill).toHaveBeenCalledTimes(1);
    expect(lateSbx.close).toHaveBeenCalledTimes(1);

    const rows = await database.db
      .select()
      .from(sandboxes)
      .where(eq(sandboxes.chatId, chat.id));
    expect(rows).toHaveLength(0);
  });

  it('serves sandbox status & enforces HTTP validation on workspace file routes', async () => {
    const createChatRes = await fetch(`${baseUrl}/chats`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Sandbox HTTP Route Test' }),
    });
    const chat = (await createChatRes.json()) as ChatSummaryDto;
    createdChatIds.add(chat.id);

    const sbxRes = await fetch(`${baseUrl}/chats/${chat.id}/sandbox`);
    expect(sbxRes.status).toBe(200);
    expect(await sbxRes.json()).toEqual({ sandbox: null });

    const missingPathRes = await fetch(`${baseUrl}/chats/${chat.id}/files/content`);
    expect(missingPathRes.status).toBe(400);

    const noProvisionedFilesRes = await fetch(`${baseUrl}/chats/${chat.id}/files`);
    expect(noProvisionedFilesRes.status).toBe(404);
  });

  it('exports runtime provider token constant', () => {
    expect(typeof SANDBOX_RUNTIME).toBe('symbol');
  });
});
