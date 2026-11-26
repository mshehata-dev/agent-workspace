import type { Sandbox } from '@alibaba-group/opensandbox';
import { describe, expect, it, vi } from 'vitest';
import {
  normalizeDirectHostEndpoint,
  OpenSandboxHarnessSession,
  resolveSandboxPath,
} from './opensandbox-harness-session.js';

function createMockSandbox() {
  const files = {
    createDirectories: vi.fn().mockResolvedValue(undefined),
    writeFiles: vi.fn().mockResolvedValue(undefined),
    readBytes: vi.fn(),
    readFile: vi.fn(),
    readBytesStream: vi.fn(),
    getFileInfo: vi.fn(),
    listDirectory: vi.fn(),
    deleteFiles: vi.fn().mockResolvedValue(undefined),
  };

  const commands = {
    run: vi.fn(),
    interrupt: vi.fn().mockResolvedValue(undefined),
  };

  const sandbox = {
    id: 'sbx-test-1',
    files,
    commands,
    getEndpoint: vi.fn().mockResolvedValue({
      endpoint: 'localhost:8090/proxy/sbx-test-1/8080',
      headers: { 'x-proxy-token': 'abc' },
    }),
    isHealthy: vi.fn().mockResolvedValue(true),
    close: vi.fn().mockResolvedValue(undefined),
    kill: vi.fn().mockResolvedValue(undefined),
  };

  return { sandbox: sandbox as unknown as Sandbox, files, commands };
}

describe('OpenSandboxHarnessSession adapter', () => {
  it('resolves sandbox paths safely relative to baseDir', () => {
    expect(resolveSandboxPath('/workspace', '.')).toBe('/workspace');
    expect(resolveSandboxPath('/workspace', 'src/App.tsx')).toBe('/workspace/src/App.tsx');
    expect(resolveSandboxPath('/workspace', '/tmp/info.txt')).toBe('/tmp/info.txt');
  });

  it('writes files using decimal permissions (644 files / 755 dirs)', async () => {
    const { sandbox, files } = createMockSandbox();
    const session = new OpenSandboxHarnessSession({
      sandbox,
      defaultWorkingDirectory: '/workspace',
      ports: [4000, 8080],
    });

    await session.writeTextFile({
      path: 'src/index.ts',
      content: 'export const x = 1;',
    });

    expect(files.createDirectories).toHaveBeenCalledWith([
      { path: '/workspace/src', mode: 755 },
    ]);
    expect(files.writeFiles).toHaveBeenCalledWith([
      {
        path: '/workspace/src/index.ts',
        data: 'export const x = 1;',
        mode: 644,
      },
    ]);
  });

  it('normalizes scheme and injects OpenSandbox API key header in getPortEndpoint', async () => {
    const { sandbox } = createMockSandbox();
    const session = new OpenSandboxHarnessSession({
      sandbox,
      defaultWorkingDirectory: '/workspace',
      ports: [4000, 8080],
      apiKey: 'secret-sandbox-key',
    });

    const httpEndpoint = await session.getPortEndpoint({ port: 8080, protocol: 'http' });
    expect(httpEndpoint).toEqual({
      url: 'http://localhost:8090/proxy/sbx-test-1/8080',
      headers: {
        'x-proxy-token': 'abc',
        'OPEN-SANDBOX-API-KEY': 'secret-sandbox-key',
      },
    });

    const wsEndpoint = await session.getPortEndpoint({ port: 4000, protocol: 'ws' });
    expect(wsEndpoint.url).toBe('ws://localhost:8090/proxy/sbx-test-1/8080');
  });

  it('exposes restricted() without network lifecycle or endpoint controls', () => {
    const { sandbox } = createMockSandbox();
    const session = new OpenSandboxHarnessSession({
      sandbox,
      defaultWorkingDirectory: '/workspace',
      ports: [4000, 8080],
    });

    const restricted = session.restricted() as Record<string, unknown>;
    expect(typeof restricted['run']).toBe('function');
    expect(typeof restricted['spawn']).toBe('function');
    expect(typeof restricted['readTextFile']).toBe('function');
    expect(restricted['getPortEndpoint']).toBeUndefined();
    expect(restricted['stop']).toBeUndefined();
    expect(restricted['destroy']).toBeUndefined();
  });

  it('bounds run() stdout when maxOutputLength is specified and handles spawn kill()', async () => {
    const { sandbox, commands } = createMockSandbox();
    commands.run.mockImplementation(
      async (
        _cmd: string,
        _opts: unknown,
        handlers: {
          onInit?: (init: { id: string }) => void;
          onStdout?: (msg: { text: string }) => void;
        },
      ) => {
        handlers.onInit?.({ id: 'exec-42' });
        handlers.onStdout?.({ text: 'hello world from sandbox' });
        return { exitCode: 0 };
      },
    );

    const session = new OpenSandboxHarnessSession({
      sandbox,
      defaultWorkingDirectory: '/workspace',
      ports: [4000, 8080],
    });

    const res = await session.run({ command: 'echo hello', maxOutputLength: 5 });
    expect(res).toEqual({
      exitCode: 0,
      stdout: 'hello',
      stderr: '',
      stdoutLength: 24,
      stderrLength: 0,
    });

    // Simulate long-running command interrupted by kill()
    commands.run.mockImplementationOnce(
      async (
        _cmd: string,
        _opts: unknown,
        handlers: { onInit?: (init: { id: string }) => void },
        signal: AbortSignal,
      ) => {
        handlers.onInit?.({ id: 'exec-99' });
        await new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      },
    );

    const proc = await session.spawn({ command: 'sleep 30' });
    await proc.kill();
    expect(commands.interrupt).toHaveBeenCalledWith('exec-99');
    expect(await proc.wait()).toEqual({ exitCode: 137 });
  });

  it('normalizes host.docker.internal direct endpoints to 127.0.0.1 for loopback OpenSandbox domains', async () => {
    expect(
      normalizeDirectHostEndpoint('host.docker.internal:41759', 'localhost:8090'),
    ).toBe('127.0.0.1:41759');
    expect(
      normalizeDirectHostEndpoint('host.docker.internal:41759', 'opensandbox:8090'),
    ).toBe('host.docker.internal:41759');

    const { sandbox } = createMockSandbox();
    const getSandboxEndpoint = vi.fn().mockResolvedValue({
      endpoint: 'host.docker.internal:41759',
      headers: {},
    });
    (sandbox as unknown as { sandboxes: unknown }).sandboxes = { getSandboxEndpoint };

    const session = new OpenSandboxHarnessSession({
      sandbox,
      defaultWorkingDirectory: '/workspace',
      ports: [4000, 8080],
      opensandboxDomain: 'localhost:8090',
    });

    await expect(
      session.getDirectPortEndpoint({ port: 8080, protocol: 'http' }),
    ).resolves.toEqual({
      url: 'http://127.0.0.1:41759',
      headers: {},
    });
    expect(getSandboxEndpoint).toHaveBeenCalledWith('sbx-test-1', 8080, false);
  });
});
