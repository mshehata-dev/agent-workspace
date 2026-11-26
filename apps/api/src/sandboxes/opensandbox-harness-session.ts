import { posix } from 'node:path';
import type {
  HarnessV1NetworkSandboxSession,
  HarnessV1PortEndpoint,
} from '@ai-sdk/harness';
import type {
  Experimental_SandboxDirectoryEntry,
  Experimental_SandboxFileStat,
  Experimental_SandboxProcess,
  Experimental_SandboxSession,
} from 'ai';
import { SandboxApiException, type Sandbox } from '@alibaba-group/opensandbox';

type SandboxRunOptions = Parameters<Experimental_SandboxSession['run']>[0];
type SandboxRunResult = Awaited<ReturnType<Experimental_SandboxSession['run']>>;
type SandboxSpawnOptions = Parameters<Experimental_SandboxSession['spawn']>[0];

export interface OpenSandboxHarnessSessionOptions {
  readonly sandbox: Sandbox;
  readonly defaultWorkingDirectory: string;
  readonly ports: ReadonlyArray<number>;
  readonly apiKey?: string;
  readonly opensandboxDomain?: string;
  readonly onStop?: () => Promise<void>;
  readonly onDestroy?: () => Promise<void>;
}

const textEncoder = new TextEncoder();

export function resolveSandboxPath(baseDir: string, targetPath: string): string {
  if (!targetPath || targetPath === '.') {
    return baseDir;
  }
  return posix.isAbsolute(targetPath)
    ? posix.normalize(targetPath)
    : posix.resolve(baseDir, targetPath);
}

function isNotFoundError(error: unknown): boolean {
  if (error instanceof SandboxApiException && error.statusCode === 404) {
    return true;
  }
  const message =
    error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return (
    message.includes('404') ||
    message.includes('not found') ||
    message.includes('no such file') ||
    message.includes('enoent')
  );
}

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'AbortError' || error.message.toLowerCase().includes('aborted'))
  );
}

async function readStreamToBuffer(
  stream: ReadableStream<Uint8Array>,
  abortSignal?: AbortSignal,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Buffer[] = [];
  try {
    while (true) {
      abortSignal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if (value) chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

async function consumeStreamText(
  stream: ReadableStream<Uint8Array>,
  maxOutputLength?: number,
): Promise<{ text: string; length: number }> {
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let text = '';
  let length = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const chunkText = decoder.decode(value, { stream: true });
      length += chunkText.length;
      if (maxOutputLength == null) {
        text += chunkText;
      } else if (text.length < maxOutputLength) {
        text += chunkText.slice(0, maxOutputLength - text.length);
      }
    }
    const trailing = decoder.decode();
    if (trailing.length > 0) {
      length += trailing.length;
      if (maxOutputLength == null) {
        text += trailing;
      } else if (text.length < maxOutputLength) {
        text += trailing.slice(0, maxOutputLength - text.length);
      }
    }
  } finally {
    reader.releaseLock();
  }

  return { text, length };
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]']);

function extractHostname(domainOrUrl: string): string {
  const trimmed = domainOrUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(/^[a-z]+:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`);
    return parsed.hostname.toLowerCase();
  } catch {
    return trimmed.split(':')[0]?.toLowerCase() ?? '';
  }
}

/**
 * Rewrites `host.docker.internal` direct endpoints to `127.0.0.1` when the API
 * talks to OpenSandbox over loopback so preview HTTP/WS traffic reaches
 * host-published container ports directly without losing the `Host` header.
 */
export function normalizeDirectHostEndpoint(
  rawEndpoint: string,
  opensandboxDomain?: string,
): string {
  if (!opensandboxDomain || !LOOPBACK_HOSTS.has(extractHostname(opensandboxDomain))) {
    return rawEndpoint;
  }
  return rawEndpoint.replace(
    /^((?:https?|wss?):\/\/)?host\.docker\.internal(?=(?::\d+)?(?:\/|$))/i,
    '$1127.0.0.1',
  );
}

function formatEndpointUrl(
  rawEndpoint: string,
  protocol: 'http' | 'https' | 'ws' = 'http',
): string {
  if (/^(https?|wss?):\/\//i.test(rawEndpoint)) {
    return rawEndpoint.replace(/^(https?|wss?)/i, protocol);
  }
  return `${protocol}://${rawEndpoint}`;
}

/**
 * Adapts an OpenSandbox `Sandbox` instance to the AI SDK
 * `HarnessV1NetworkSandboxSession` interface.
 */
export class OpenSandboxHarnessSession implements HarnessV1NetworkSandboxSession {
  public readonly id: string;
  public readonly defaultWorkingDirectory: string;
  public readonly ports: ReadonlyArray<number>;
  public readonly description: string;

  private readonly sandbox: Sandbox;
  private readonly apiKey: string | undefined;
  private readonly opensandboxDomain: string | undefined;
  private readonly onStop: (() => Promise<void>) | undefined;
  private readonly onDestroy: (() => Promise<void>) | undefined;

  constructor(options: OpenSandboxHarnessSessionOptions) {
    this.sandbox = options.sandbox;
    this.id = options.sandbox.id;
    this.defaultWorkingDirectory = options.defaultWorkingDirectory;
    this.ports = options.ports;
    this.apiKey = options.apiKey;
    this.opensandboxDomain = options.opensandboxDomain;
    this.onStop = options.onStop;
    this.onDestroy = options.onDestroy;

    const devPort = options.ports[1] ?? options.ports[0] ?? 8080;
    this.description = [
      `Isolated Linux container managed by OpenSandbox (id: ${this.id}).`,
      `Working directory: ${this.defaultWorkingDirectory}.`,
      'Node.js 24, pnpm, git, python3, and ripgrep are installed.',
      `Dev servers should bind to 0.0.0.0:${devPort} for live preview.`,
    ].join(' ');
  }

  public get underlyingSandbox(): Sandbox {
    return this.sandbox;
  }

  public readonly readFile = async (options: {
    path: string;
    abortSignal?: AbortSignal;
  }): Promise<ReadableStream<Uint8Array> | null> => {
    options.abortSignal?.throwIfAborted();
    const absPath = resolveSandboxPath(this.defaultWorkingDirectory, options.path);
    const info = await this.stat({ path: absPath, abortSignal: options.abortSignal });
    if (!info) return null;

    try {
      const iterable = this.sandbox.files.readBytesStream(absPath);
      const iterator = iterable[Symbol.asyncIterator]();
      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            options.abortSignal?.throwIfAborted();
            const next = await iterator.next();
            if (next.done) {
              controller.close();
            } else {
              controller.enqueue(next.value);
            }
          } catch (error) {
            controller.error(error);
          }
        },
        async cancel() {
          if (typeof iterator.return === 'function') {
            await iterator.return();
          }
        },
      });
    } catch (error) {
      if (isNotFoundError(error)) return null;
      throw error;
    }
  };

  public readonly readBinaryFile = async (options: {
    path: string;
    abortSignal?: AbortSignal;
  }): Promise<Uint8Array | null> => {
    options.abortSignal?.throwIfAborted();
    const absPath = resolveSandboxPath(this.defaultWorkingDirectory, options.path);
    try {
      return await this.sandbox.files.readBytes(absPath);
    } catch (error) {
      if (isNotFoundError(error)) return null;
      throw error;
    }
  };

  public readonly readTextFile = async (options: {
    path: string;
    encoding?: string;
    startLine?: number;
    endLine?: number;
    abortSignal?: AbortSignal;
  }): Promise<string | null> => {
    options.abortSignal?.throwIfAborted();
    const absPath = resolveSandboxPath(this.defaultWorkingDirectory, options.path);
    let content: string;
    try {
      if (
        !options.encoding ||
        options.encoding.toLowerCase() === 'utf-8' ||
        options.encoding.toLowerCase() === 'utf8'
      ) {
        content = await this.sandbox.files.readFile(absPath, { encoding: 'utf-8' });
      } else {
        const bytes = await this.sandbox.files.readBytes(absPath);
        content = Buffer.from(bytes).toString(options.encoding as BufferEncoding);
      }
    } catch (error) {
      if (isNotFoundError(error)) return null;
      throw error;
    }

    if (options.startLine == null && options.endLine == null) {
      return content;
    }

    const lines = content.split(/\r?\n/);
    const startIdx = Math.max(0, (options.startLine ?? 1) - 1);
    const endIdx =
      options.endLine != null ? Math.min(lines.length, options.endLine) : lines.length;
    return lines.slice(startIdx, endIdx).join('\n');
  };

  public readonly writeFile = async (options: {
    path: string;
    content: ReadableStream<Uint8Array>;
    abortSignal?: AbortSignal;
  }): Promise<void> => {
    const bytes = await readStreamToBuffer(options.content, options.abortSignal);
    await this.writeBinaryFile({
      path: options.path,
      content: bytes,
      abortSignal: options.abortSignal,
    });
  };

  public readonly writeBinaryFile = async (options: {
    path: string;
    content: Uint8Array;
    abortSignal?: AbortSignal;
  }): Promise<void> => {
    options.abortSignal?.throwIfAborted();
    const absPath = resolveSandboxPath(this.defaultWorkingDirectory, options.path);
    await this.ensureParentDirectory(absPath);
    await this.sandbox.files.writeFiles([
      {
        path: absPath,
        data: options.content,
        // OpenSandbox expects decimal permission integers (644, not octal 0o644)
        mode: 644,
      },
    ]);
  };

  public readonly writeTextFile = async (options: {
    path: string;
    content: string;
    encoding?: string;
    abortSignal?: AbortSignal;
  }): Promise<void> => {
    options.abortSignal?.throwIfAborted();
    const absPath = resolveSandboxPath(this.defaultWorkingDirectory, options.path);
    await this.ensureParentDirectory(absPath);

    const encoding = options.encoding?.toLowerCase();
    const data =
      !encoding || encoding === 'utf-8' || encoding === 'utf8'
        ? options.content
        : Buffer.from(options.content, encoding as BufferEncoding);

    await this.sandbox.files.writeFiles([
      {
        path: absPath,
        data,
        mode: 644,
      },
    ]);
  };

  public readonly stat = async (options: {
    path: string;
    abortSignal?: AbortSignal;
  }): Promise<Experimental_SandboxFileStat | null> => {
    options.abortSignal?.throwIfAborted();
    const absPath = resolveSandboxPath(this.defaultWorkingDirectory, options.path);
    try {
      const result = await this.sandbox.files.getFileInfo([absPath]);
      const info = result[absPath] ?? Object.values(result)[0];
      if (!info) return null;

      const type: Experimental_SandboxFileStat['type'] =
        info.type === 'directory'
          ? 'directory'
          : info.type === 'file'
            ? 'file'
            : 'other';

      return {
        type,
        size: info.size ?? 0,
      };
    } catch (error) {
      if (isNotFoundError(error)) return null;
      throw error;
    }
  };

  public readonly listDirectory = async (options: {
    path: string;
    abortSignal?: AbortSignal;
  }): Promise<Array<Experimental_SandboxDirectoryEntry> | null> => {
    options.abortSignal?.throwIfAborted();
    const absPath = resolveSandboxPath(this.defaultWorkingDirectory, options.path);
    const stat = await this.stat({ path: absPath, abortSignal: options.abortSignal });
    if (!stat) return null;
    if (stat.type !== 'directory') {
      throw new Error(`Path is not a directory: ${absPath}`);
    }

    const entries = await this.sandbox.files.listDirectory({
      path: absPath,
      depth: 1,
    });

    const normalizedDir = posix.normalize(absPath);
    const mapped: Experimental_SandboxDirectoryEntry[] = [];
    for (const entry of entries) {
      const entryPath = posix.normalize(entry.path);
      if (entryPath === normalizedDir) continue;
      const name = posix.basename(entryPath);
      if (!name || name === '.') continue;
      mapped.push({
        name,
        type: entry.type ?? 'other',
      });
    }
    return mapped;
  };

  public readonly deleteFile = async (options: {
    path: string;
    abortSignal?: AbortSignal;
  }): Promise<boolean> => {
    options.abortSignal?.throwIfAborted();
    const absPath = resolveSandboxPath(this.defaultWorkingDirectory, options.path);
    const stat = await this.stat({ path: absPath, abortSignal: options.abortSignal });
    if (!stat) return false;
    if (stat.type === 'directory') {
      throw new Error(`Cannot delete directory via deleteFile: ${absPath}`);
    }
    await this.sandbox.files.deleteFiles([absPath]);
    return true;
  };

  public readonly spawn: Experimental_SandboxSession['spawn'] = ((
    options: SandboxSpawnOptions,
  ) => {
    if (options.stdin === true) {
      return Promise.reject(
        new Error('Writable stdin is not supported by OpenSandbox spawn()'),
      );
    }
    return Promise.resolve(this.spawnProcess(options));
  }) as Experimental_SandboxSession['spawn'];

  public readonly run = async (
    options: SandboxRunOptions,
  ): Promise<SandboxRunResult> => {
    const proc = await this.spawn({
      command: options.command,
      workingDirectory: options.workingDirectory,
      env: options.env,
      abortSignal: options.abortSignal,
      stdin: false,
    });

    const [stdoutRes, stderrRes, waitRes] = await Promise.all([
      consumeStreamText(proc.stdout, options.maxOutputLength),
      consumeStreamText(proc.stderr, options.maxOutputLength),
      proc.wait(),
    ]);

    return {
      exitCode: waitRes.exitCode,
      stdout: stdoutRes.text,
      stderr: stderrRes.text,
      ...(options.maxOutputLength != null
        ? {
            stdoutLength: stdoutRes.length,
            stderrLength: stderrRes.length,
          }
        : {}),
    };
  };

  public readonly getPortEndpoint = async (options: {
    port: number;
    protocol?: 'http' | 'https' | 'ws';
  }): Promise<HarnessV1PortEndpoint> => {
    const endpoint = await this.sandbox.getEndpoint(options.port);
    const url = formatEndpointUrl(endpoint.endpoint, options.protocol ?? 'http');
    const headers: Record<string, string> = {
      ...(endpoint.headers ?? {}),
    };
    if (this.apiKey) {
      headers['OPEN-SANDBOX-API-KEY'] = this.apiKey;
    }
    return { url, headers };
  };

  /**
   * Resolves the container port's direct host-mapped endpoint when available,
   * bypassing OpenSandbox's `/proxy` hop (which strips `Host` and triggers Vite
   * `allowedHosts` 403 blocks). Falls back to `getPortEndpoint`.
   */
  public readonly getDirectPortEndpoint = async (options: {
    port: number;
    protocol?: 'http' | 'https' | 'ws';
  }): Promise<HarnessV1PortEndpoint> => {
    const sandboxesApi = (
      this.sandbox as Sandbox & {
        sandboxes?: {
          getSandboxEndpoint?: (
            sandboxId: string,
            port: number,
            useServerProxy?: boolean,
          ) => Promise<{ endpoint: string; headers?: Record<string, string> }>;
        };
      }
    ).sandboxes;

    if (typeof sandboxesApi?.getSandboxEndpoint === 'function') {
      try {
        const direct = await sandboxesApi.getSandboxEndpoint(
          this.sandbox.id,
          options.port,
          false,
        );
        if (direct?.endpoint) {
          const normalized = normalizeDirectHostEndpoint(
            direct.endpoint,
            this.opensandboxDomain,
          );
          return {
            url: formatEndpointUrl(normalized, options.protocol ?? 'http'),
            headers: { ...(direct.headers ?? {}) },
          };
        }
      } catch {
        // Fall back to configured endpoint resolution below
      }
    }

    return this.getPortEndpoint(options);
  };

  public readonly getPortUrl = async (options: {
    port: number;
    protocol?: 'http' | 'https' | 'ws';
  }): Promise<string> => {
    const resolved = await this.getPortEndpoint(options);
    return resolved.url;
  };

  public readonly stop = async (): Promise<void> => {
    if (this.onStop) {
      await this.onStop();
      return;
    }
    await this.sandbox.close().catch(() => undefined);
  };

  public readonly destroy = async (): Promise<void> => {
    if (this.onDestroy) {
      await this.onDestroy();
      return;
    }
    await this.sandbox.kill().catch(() => undefined);
    await this.sandbox.close().catch(() => undefined);
  };

  public readonly restricted = (): Experimental_SandboxSession => ({
    description: this.description,
    readFile: this.readFile,
    readBinaryFile: this.readBinaryFile,
    readTextFile: this.readTextFile,
    writeFile: this.writeFile,
    writeBinaryFile: this.writeBinaryFile,
    writeTextFile: this.writeTextFile,
    stat: this.stat,
    listDirectory: this.listDirectory,
    deleteFile: this.deleteFile,
    spawn: this.spawn,
    run: this.run,
  });

  private async ensureParentDirectory(absFilePath: string): Promise<void> {
    const parent = posix.dirname(absFilePath);
    if (!parent || parent === '/' || parent === '.') return;
    try {
      await this.sandbox.files.createDirectories([{ path: parent, mode: 755 }]);
    } catch {
      // Directory may already exist; writeFiles will surface real errors.
    }
  }

  private spawnProcess(
    options: SandboxSpawnOptions,
  ): Experimental_SandboxProcess {
    const cwd = options.workingDirectory
      ? resolveSandboxPath(this.defaultWorkingDirectory, options.workingDirectory)
      : this.defaultWorkingDirectory;

    const controller = new AbortController();
    let killedByCaller = false;
    let executionId: string | undefined;

    const onCallerAbort = () => {
      controller.abort(options.abortSignal?.reason);
      if (executionId) {
        void this.sandbox.commands.interrupt(executionId).catch(() => undefined);
      }
    };

    if (options.abortSignal) {
      if (options.abortSignal.aborted) {
        controller.abort(options.abortSignal.reason);
      } else {
        options.abortSignal.addEventListener('abort', onCallerAbort, { once: true });
      }
    }

    let stdoutController!: ReadableStreamDefaultController<Uint8Array>;
    let stderrController!: ReadableStreamDefaultController<Uint8Array>;
    const stdout = new ReadableStream<Uint8Array>({
      start(c) {
        stdoutController = c;
      },
    });
    const stderr = new ReadableStream<Uint8Array>({
      start(c) {
        stderrController = c;
      },
    });

    const waitPromise = (async (): Promise<{ exitCode: number }> => {
      try {
        const execution = await this.sandbox.commands.run(
          options.command,
          {
            workingDirectory: cwd,
            ...(options.env ? { envs: options.env } : {}),
          },
          {
            skipAccumulation: true,
            onInit: (init) => {
              if (init.id) executionId = init.id;
            },
            onStdout: (msg) => {
              if (msg.text) {
                try {
                  stdoutController.enqueue(textEncoder.encode(msg.text));
                } catch {
                  // Stream already closed
                }
              }
            },
            onStderr: (msg) => {
              if (msg.text) {
                try {
                  stderrController.enqueue(textEncoder.encode(msg.text));
                } catch {
                  // Stream already closed
                }
              }
            },
          },
          controller.signal,
        );

        const exitCode =
          execution.exitCode ??
          execution.error?.exitCode ??
          (execution.error ? 1 : 0);

        return { exitCode };
      } catch (error) {
        if (options.abortSignal?.aborted) {
          throw options.abortSignal.reason ?? error;
        }
        if (killedByCaller || isAbortError(error)) {
          return { exitCode: 137 };
        }
        throw error;
      } finally {
        options.abortSignal?.removeEventListener('abort', onCallerAbort);
        try {
          stdoutController.close();
        } catch {
          // Already closed
        }
        try {
          stderrController.close();
        } catch {
          // Already closed
        }
      }
    })();

    // Prevent unhandled rejection if caller only consumes streams without calling wait().
    waitPromise.catch(() => undefined);

    return {
      stdout,
      stderr,
      wait: () => waitPromise,
      kill: async () => {
        killedByCaller = true;
        controller.abort();
        if (executionId) {
          await this.sandbox.commands.interrupt(executionId).catch(() => undefined);
        }
      },
    };
  }
}
