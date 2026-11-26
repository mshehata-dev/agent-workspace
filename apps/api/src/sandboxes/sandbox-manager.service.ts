import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { posix } from 'node:path';
import type {
  PreviewStatusDto,
  SandboxDto,
  WorkspaceFileContentDto,
  WorkspaceFileNode,
} from '@agent-workspace/shared';
import type { Sandbox } from '@alibaba-group/opensandbox';
import { eq, inArray } from 'drizzle-orm';
import { ChatLifecycleService } from '../chats/chat-lifecycle.service.js';
import { env } from '../config/env.js';
import { DatabaseService } from '../database/database.service.js';
import { sandboxes, type SandboxRow } from '../database/schema.js';
import { OpenSandboxHarnessSession } from './opensandbox-harness-session.js';
import {
  findStaticHtmlEntry,
  getStaticMimeType,
  hasUnbundledModuleScript,
} from './preview-routing.js';
import {
  createOpenSandboxRuntimeClient,
  SANDBOX_RUNTIME,
  type SandboxRuntimeClient,
} from './sandbox-runtime.js';
import { decodeWorkspaceFileContent, sanitizeWorkspacePath } from './workspace-paths.js';

export const SANDBOX_POOL_CONFIG = Symbol('SANDBOX_POOL_CONFIG');

export interface SandboxPoolConfig {
  targetSize: number;
}

export interface SandboxPoolMetrics {
  targetSize: number;
  availableCount: number;
  replenishingCount: number;
}

const BRIDGE_PORT = 4000;

const IGNORED_TREE_DIRS = new Set([
  'node_modules',
  '.git',
  '.next',
  '.nuxt',
  'dist',
  'build',
  '.vite',
  '.turbo',
  '.pnpm-store',
  '.ai-sdk-harness',
]);

export interface AcquiredSandbox {
  record: SandboxRow;
  session: OpenSandboxHarnessSession;
}

function createAbortError(reason?: unknown): Error {
  if (reason instanceof Error) return reason;
  const err = new Error(typeof reason === 'string' && reason ? reason : 'Operation aborted');
  err.name = 'AbortError';
  return err;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function raceWithAbort<T>(promise: Promise<T>, abortSignal?: AbortSignal): Promise<T> {
  if (!abortSignal) return promise;
  if (abortSignal.aborted) {
    return Promise.reject(createAbortError(abortSignal.reason));
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(createAbortError(abortSignal.reason));
    abortSignal.addEventListener('abort', onAbort, { once: true });

    promise.then(
      (value) => {
        abortSignal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        abortSignal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/**
 * Manages per-chat OpenSandbox container provisioning, a pre-warmed standby pool
 * for sub-second acquisition, liveness detection, workspace file inspection,
 * and concurrency-fenced teardown.
 */
@Injectable()
export class SandboxManager implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SandboxManager.name);
  private readonly runtime: SandboxRuntimeClient;
  private readonly activeSessions = new Map<string, OpenSandboxHarnessSession>();
  private readonly inFlightAcquires = new Map<string, Promise<AcquiredSandbox>>();
  private readonly chatEpoch = new Map<string, number>();

  private readonly warmPoolTargetSize: number;
  private readonly warmPool: Sandbox[] = [];
  private readonly activeWarmReplenishes = new Set<Promise<void>>();
  private shuttingDown = false;

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Optional() @Inject(ChatLifecycleService) private readonly chatLifecycle?: ChatLifecycleService,
    @Optional() @Inject(SANDBOX_RUNTIME) runtime?: SandboxRuntimeClient,
    @Optional() @Inject(SANDBOX_POOL_CONFIG) poolConfig?: SandboxPoolConfig,
  ) {
    this.runtime = runtime ?? createOpenSandboxRuntimeClient();
    this.warmPoolTargetSize =
      poolConfig?.targetSize ?? (process.env.VITEST ? 0 : env.SANDBOX_WARM_POOL_SIZE);
  }

  onModuleInit(): void {
    this.chatLifecycle?.registerBeforeChatDelete(20, (chatId) =>
      this.destroyByChatId(chatId),
    );

    if (this.warmPoolTargetSize > 0) {
      void this.reapOrAdoptWarmPool().then(() => this.replenishWarmPool());
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.shuttingDown = true;

    if (this.activeWarmReplenishes.size > 0) {
      await Promise.allSettled(Array.from(this.activeWarmReplenishes));
    }

    while (this.warmPool.length > 0) {
      const warm = this.warmPool.pop()!;
      await warm.kill().catch(() => undefined);
      await warm.close().catch(() => undefined);
    }

    for (const session of this.activeSessions.values()) {
      await session.underlyingSandbox.close().catch(() => undefined);
    }
    this.activeSessions.clear();
    await this.runtime.close().catch(() => undefined);
  }

  getPoolMetrics(): SandboxPoolMetrics {
    return {
      targetSize: this.warmPoolTargetSize,
      availableCount: this.warmPool.length,
      replenishingCount: this.activeWarmReplenishes.size,
    };
  }

  /**
   * Acquires a ready OpenSandbox container for a chat, claiming from the warm
   * pool in milliseconds when available and deduplicating concurrent calls.
   */
  async acquire(chatId: string, abortSignal?: AbortSignal): Promise<AcquiredSandbox> {
    if (abortSignal?.aborted) {
      throw createAbortError(abortSignal.reason);
    }

    let flight = this.inFlightAcquires.get(chatId);
    if (!flight) {
      const epoch = this.getEpoch(chatId);
      flight = this.acquireInternal(chatId, epoch).finally(() => {
        if (this.inFlightAcquires.get(chatId) === flight) {
          this.inFlightAcquires.delete(chatId);
        }
      });
      this.inFlightAcquires.set(chatId, flight);
      flight.catch(() => undefined);
    }

    return raceWithAbort(flight, abortSignal);
  }

  async getStatus(chatId: string): Promise<SandboxDto | null> {
    const row = await this.getSandboxRow(chatId);
    if (!row) return null;

    if (row.containerId && (row.status === 'ready' || row.status === 'creating')) {
      const isAlive = await this.checkLiveHealth(chatId, row.containerId);
      if (!isAlive) {
        const updated = await this.upsertSandboxRow(chatId, {
          status: 'error',
          errorMessage: 'Sandbox container exited unexpectedly or was removed',
          agentSessionId: null,
          harnessResumeState: null,
        });
        return this.toDto(updated);
      }
    }

    return this.toDto(row);
  }

  async resetSandbox(chatId: string): Promise<SandboxDto> {
    await this.destroyByChatId(chatId);
    const { record } = await this.acquire(chatId);
    return this.toDto(record);
  }

  async destroyByChatId(chatId: string): Promise<void> {
    this.bumpEpoch(chatId);

    const inFlight = this.inFlightAcquires.get(chatId);
    if (inFlight) {
      await inFlight.catch(() => undefined);
    }

    const row = await this.getSandboxRow(chatId);
    const cached = this.activeSessions.get(chatId);

    if (cached) {
      await cached.underlyingSandbox.kill().catch(() => undefined);
      await cached.underlyingSandbox.close().catch(() => undefined);
      this.activeSessions.delete(chatId);
    } else if (row?.containerId) {
      await this.runtime.killSandbox(row.containerId).catch(() => undefined);
    }

    await this.database.db.delete(sandboxes).where(eq(sandboxes.chatId, chatId));
  }

  async getSandboxRow(chatId: string): Promise<SandboxRow | null> {
    const [row] = await this.database.db
      .select()
      .from(sandboxes)
      .where(eq(sandboxes.chatId, chatId))
      .limit(1);
    return row ?? null;
  }

  async updateHarnessSessionState(params: {
    chatId: string;
    agentSessionId: string | null;
    harnessResumeState: Record<string, unknown> | null;
  }): Promise<void> {
    await this.upsertSandboxRow(params.chatId, {
      agentSessionId: params.agentSessionId,
      harnessResumeState: params.harnessResumeState,
      lastActiveAt: new Date(),
    });
  }

  async touchLastActive(chatId: string): Promise<void> {
    await this.database.db
      .update(sandboxes)
      .set({ lastActiveAt: new Date(), updatedAt: new Date() })
      .where(eq(sandboxes.chatId, chatId));
  }

  async cleanupOrphanedBridge(chatId: string): Promise<void> {
    const session = this.activeSessions.get(chatId);
    if (!session) return;
    await session
      .run({
        command:
          'pkill -f ".harness-bootstrap/.*/bridge\\.mjs" || true; chmod -R u+rwX "$HOME/.ai-sdk-harness/.harness-bootstrap" 2>/dev/null || true',
        workingDirectory: env.SANDBOX_WORKSPACE_DIR,
      })
      .catch(() => undefined);
  }

  async release(sandboxId: string): Promise<void> {
    for (const [chatId, session] of this.activeSessions.entries()) {
      if (session.id === sandboxId) {
        await session.underlyingSandbox.close().catch(() => undefined);
        this.activeSessions.delete(chatId);
      }
    }
  }

  async listFiles(chatId: string): Promise<WorkspaceFileNode[]> {
    const session = await this.getAliveSessionOrThrow(chatId);
    const rootDir = env.SANDBOX_WORKSPACE_DIR;
    const ignored = JSON.stringify(Array.from(IGNORED_TREE_DIRS));

    const script = `
const fs = require('node:fs');
const path = require('node:path');
const root = ${JSON.stringify(rootDir)};
const ignored = new Set(${ignored});
function walk(dir, depth) {
  if (depth > 8) return [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const nodes = [];
  for (const entry of entries) {
    if (ignored.has(entry.name)) continue;
    const full = path.posix.join(dir, entry.name);
    const rel = path.posix.relative(root, full);
    if (entry.isDirectory()) {
      nodes.push({
        name: entry.name,
        path: rel,
        type: 'directory',
        children: walk(full, depth + 1),
      });
    } else if (entry.isFile()) {
      let size = 0;
      try { size = fs.statSync(full).size; } catch {}
      nodes.push({ name: entry.name, path: rel, type: 'file', size });
    }
  }
  nodes.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  return nodes;
}
process.stdout.write(JSON.stringify(walk(root, 0)));
`.trim();

    const scriptB64 = Buffer.from(script, 'utf8').toString('base64');
    const result = await session.run({
      command: `node -e "eval(Buffer.from('${scriptB64}','base64').toString('utf8'))"`,
      workingDirectory: rootDir,
    });

    if (result.exitCode !== 0) {
      throw new ServiceUnavailableException(
        `Failed to inspect workspace files: ${result.stderr || 'unknown error'}`,
      );
    }

    return JSON.parse(result.stdout || '[]') as WorkspaceFileNode[];
  }

  async readRawWorkspaceFile(
    chatId: string,
    requestedPath: string,
  ): Promise<{ relativePath: string; bytes: Uint8Array } | null> {
    const session = await this.getAliveSessionOrThrow(chatId);
    const rootDir = posix.normalize(env.SANDBOX_WORKSPACE_DIR);
    const { absolutePath, relativePath } = sanitizeWorkspacePath(rootDir, requestedPath);

    const bytes = await session.readBinaryFile({ path: absolutePath });
    if (bytes === null) {
      return null;
    }

    return { relativePath, bytes };
  }

  async readFile(chatId: string, requestedPath: string): Promise<WorkspaceFileContentDto> {
    const raw = await this.readRawWorkspaceFile(chatId, requestedPath);
    if (!raw) {
      throw new NotFoundException(`File not found: ${requestedPath}`);
    }

    return decodeWorkspaceFileContent(raw.relativePath, raw.bytes);
  }

  async getPreviewTarget(chatId: string): Promise<{
    targetUrl: string;
    headers: Record<string, string>;
    port: number;
  }> {
    const row = await this.getSandboxRow(chatId);
    if (!row || !row.containerId || row.status !== 'ready') {
      throw new ServiceUnavailableException('Sandbox is not ready yet');
    }

    const session = await this.getAliveSessionOrThrow(chatId);
    const port = row.previewPort ?? env.SANDBOX_DEV_PORT;
    const endpoint = await session.getDirectPortEndpoint({ port, protocol: 'http' });

    return {
      targetUrl: endpoint.url,
      headers: { ...(endpoint.headers ?? {}) },
      port,
    };
  }

  async resolveStaticPreviewAsset(
    chatId: string,
    rawUrlPath: string,
  ): Promise<{ bytes: Uint8Array; contentType: string; entryPath: string } | null> {
    const row = await this.getSandboxRow(chatId);
    if (!row || !row.containerId || row.status !== 'ready') {
      return null;
    }

    const rawPath = (rawUrlPath.split('?')[0] ?? '/').trim();
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawPath);
    } catch {
      return null;
    }

    const cleanRel = decoded.replace(/^\/+/, '');
    if (!cleanRel || cleanRel.endsWith('/')) {
      const files = await this.listFiles(chatId).catch(() => []);
      const entry = findStaticHtmlEntry(files);
      if (!entry) return null;

      const raw = await this.readRawWorkspaceFile(chatId, entry).catch(() => null);
      if (!raw) return null;

      const html = new TextDecoder('utf-8', { fatal: false }).decode(raw.bytes);
      if (hasUnbundledModuleScript(html)) return null;

      return {
        bytes: raw.bytes,
        contentType: getStaticMimeType(entry),
        entryPath: entry,
      };
    }

    if (
      cleanRel.startsWith('@vite') ||
      cleanRel.startsWith('@fs') ||
      /\.(?:tsx?|jsx)$/i.test(cleanRel)
    ) {
      return null;
    }

    const raw = await this.readRawWorkspaceFile(chatId, cleanRel).catch(() => null);
    if (!raw) return null;

    if (/\.(?:html|htm)$/i.test(raw.relativePath)) {
      const html = new TextDecoder('utf-8', { fatal: false }).decode(raw.bytes);
      if (hasUnbundledModuleScript(html)) return null;
    }

    return {
      bytes: raw.bytes,
      contentType: getStaticMimeType(raw.relativePath),
      entryPath: raw.relativePath,
    };
  }

  async getPreviewStatus(chatId: string): Promise<PreviewStatusDto> {
    const row = await this.getSandboxRow(chatId);
    if (!row || !row.containerId || row.status !== 'ready') {
      return { mode: 'none', entryFile: null };
    }

    let target: { targetUrl: string; headers: Record<string, string>; port: number };
    try {
      target = await this.getPreviewTarget(chatId);
    } catch {
      return { mode: 'none', entryFile: null };
    }

    if (await this.probeHttpEndpoint(target.targetUrl, target.headers, target.port)) {
      return { mode: 'live', entryFile: null };
    }

    try {
      const files = await this.listFiles(chatId);
      const entry = findStaticHtmlEntry(files);
      if (entry) {
        const raw = await this.readRawWorkspaceFile(chatId, entry);
        if (raw) {
          const html = new TextDecoder('utf-8', { fatal: false }).decode(raw.bytes);
          if (!hasUnbundledModuleScript(html)) {
            return { mode: 'static', entryFile: entry };
          }
        }
      }
    } catch {
      // Ignore transient sandbox file probe errors
    }

    return { mode: 'none', entryFile: null };
  }

  private probeHttpEndpoint(
    targetUrl: string,
    headers: Record<string, string>,
    port: number,
  ): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };

      try {
        const parsed = new URL(targetUrl);
        const reqFn = parsed.protocol === 'https:' ? httpsRequest : httpRequest;
        const req = reqFn(
          {
            protocol: parsed.protocol,
            hostname: parsed.hostname,
            port: parsed.port || undefined,
            path: `${parsed.pathname.replace(/\/+$/, '') || ''}/`,
            method: 'GET',
            headers: {
              ...headers,
              host: `localhost:${port}`,
            },
            timeout: 600,
          },
          (res) => {
            const status = res.statusCode ?? 502;
            const contentType = String(res.headers['content-type'] ?? '').toLowerCase();
            res.destroy();
            const isProxyDown =
              status === 502 ||
              status === 504 ||
              (status === 503 && contentType.includes('application/json'));
            finish(!isProxyDown && status < 500);
          },
        );
        req.on('timeout', () => {
          req.destroy();
          finish(false);
        });
        req.on('error', () => finish(false));
        req.end();
      } catch {
        finish(false);
      }
    });
  }

  /**
   * Triggers background replenishment so the warm pool stays filled to targetSize.
   * Returned promise resolves once scheduled replenish passes complete (useful in tests).
   */
  replenishWarmPool(): Promise<void> {
    if (this.shuttingDown || this.warmPoolTargetSize <= 0) {
      return Promise.resolve();
    }

    const deficit =
      this.warmPoolTargetSize - this.warmPool.length - this.activeWarmReplenishes.size;
    if (deficit <= 0) {
      return Promise.resolve();
    }

    const tasks: Array<Promise<void>> = [];
    for (let i = 0; i < deficit; i++) {
      const task = this.provisionOneWarmSandbox().finally(() => {
        this.activeWarmReplenishes.delete(task);
      });
      this.activeWarmReplenishes.add(task);
      tasks.push(task);
    }

    return Promise.all(tasks).then(() => undefined);
  }

  private async provisionOneWarmSandbox(): Promise<void> {
    try {
      const startedAt = Date.now();
      const sandbox = await this.runtime.createSandbox({
        image: env.SANDBOX_IMAGE,
        metadata: { role: 'warm-pool' },
        readyTimeoutSeconds: 60,
      });

      if (this.shuttingDown || this.warmPool.length >= this.warmPoolTargetSize) {
        await sandbox.kill().catch(() => undefined);
        await sandbox.close().catch(() => undefined);
        return;
      }

      this.warmPool.push(sandbox);
      this.logger.log(
        `Warmed standby OpenSandbox ${sandbox.id} in ${Date.now() - startedAt}ms (pool=${this.warmPool.length}/${this.warmPoolTargetSize})`,
      );
    } catch (error) {
      this.logger.warn(
        `Failed to warm standby sandbox: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async reapOrAdoptWarmPool(): Promise<void> {
    if (!this.runtime.listSandboxIdsByMetadata) return;
    try {
      const warmIds = await this.runtime.listSandboxIdsByMetadata({ role: 'warm-pool' });
      if (warmIds.length === 0) return;

      const claimedRows = await this.database.db
        .select({ containerId: sandboxes.containerId })
        .from(sandboxes)
        .where(inArray(sandboxes.containerId, warmIds));
      const claimedSet = new Set(claimedRows.map((r) => r.containerId).filter(Boolean));

      for (const sandboxId of warmIds) {
        if (claimedSet.has(sandboxId)) continue;
        if (this.warmPool.length < this.warmPoolTargetSize && !this.shuttingDown) {
          try {
            const sbx = await this.runtime.connectSandbox({
              sandboxId,
              readyTimeoutSeconds: 5,
            });
            if (await sbx.isHealthy().catch(() => false)) {
              this.warmPool.push(sbx);
              this.logger.log(`Adopted existing healthy warm sandbox ${sandboxId}`);
              continue;
            }
            await sbx.close().catch(() => undefined);
          } catch {
            // Fall through to reap
          }
        }
        await this.runtime.killSandbox(sandboxId).catch(() => undefined);
      }
    } catch (error) {
      this.logger.debug(
        `Warm pool startup reconciliation skipped: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async claimHealthyWarmSandbox(): Promise<Sandbox | null> {
    while (this.warmPool.length > 0) {
      const candidate = this.warmPool.shift()!;
      const healthy = await candidate.isHealthy().catch(() => false);
      if (healthy) {
        return candidate;
      }
      await candidate.kill().catch(() => undefined);
      await candidate.close().catch(() => undefined);
    }
    return null;
  }

  private async acquireInternal(chatId: string, epoch: number): Promise<AcquiredSandbox> {
    const cached = this.activeSessions.get(chatId);
    if (cached) {
      const healthy = await cached.underlyingSandbox.isHealthy().catch(() => false);
      if (healthy) {
        this.assertEpochUnchanged(chatId, epoch);
        const record = await this.upsertSandboxRow(chatId, {
          status: 'ready',
          errorMessage: null,
          lastActiveAt: new Date(),
        });
        return { record, session: cached };
      }
      await cached.underlyingSandbox.close().catch(() => undefined);
      this.activeSessions.delete(chatId);
    }

    const existing = await this.getSandboxRow(chatId);
    if (existing?.containerId && existing.status !== 'stopped' && existing.status !== 'error') {
      try {
        const reconnected = await this.runtime.connectSandbox({
          sandboxId: existing.containerId,
          readyTimeoutSeconds: 10,
        });
        const healthy = await reconnected.isHealthy().catch(() => false);
        if (healthy) {
          if (this.getEpoch(chatId) !== epoch) {
            await reconnected.kill().catch(() => undefined);
            await reconnected.close().catch(() => undefined);
            throw createAbortError('Sandbox acquisition fenced by delete or reset');
          }
          const session = this.wrapSession(chatId, reconnected);
          this.activeSessions.set(chatId, session);
          const record = await this.upsertSandboxRow(chatId, {
            status: 'ready',
            errorMessage: null,
            lastActiveAt: new Date(),
          });
          return { record, session };
        }
        await reconnected.close().catch(() => undefined);
      } catch (error) {
        if (isAbortError(error)) {
          throw error;
        }
        this.logger.warn(
          `Existing sandbox ${existing.containerId} for chat ${chatId} is unreachable; provisioning replacement (${error instanceof Error ? error.message : String(error)})`,
        );
      }
    }

    this.assertEpochUnchanged(chatId, epoch);

    const startedAt = Date.now();
    const warmCandidate = await this.claimHealthyWarmSandbox();
    if (warmCandidate) {
      if (this.getEpoch(chatId) !== epoch) {
        await warmCandidate.kill().catch(() => undefined);
        await warmCandidate.close().catch(() => undefined);
        throw createAbortError('Sandbox acquisition fenced by delete or reset');
      }

      const session = this.wrapSession(chatId, warmCandidate);
      this.activeSessions.set(chatId, session);
      const record = await this.upsertSandboxRow(chatId, {
        containerId: warmCandidate.id,
        status: 'ready',
        errorMessage: null,
        agentSessionId: null,
        harnessResumeState: null,
        previewPort: env.SANDBOX_DEV_PORT,
        lastActiveAt: new Date(),
      });

      this.logger.log(
        `Claimed warm OpenSandbox ${warmCandidate.id} for chat ${chatId} in ${Date.now() - startedAt}ms`,
      );
      void this.replenishWarmPool();
      return { record, session };
    }

    await this.upsertSandboxRow(chatId, {
      status: 'creating',
      errorMessage: null,
      agentSessionId: null,
      harnessResumeState: null,
      previewPort: env.SANDBOX_DEV_PORT,
    });

    try {
      const sandbox = await this.runtime.createSandbox({
        image: env.SANDBOX_IMAGE,
        metadata: { chatId },
        readyTimeoutSeconds: 60,
      });

      if (this.getEpoch(chatId) !== epoch) {
        this.logger.warn(
          `Sandbox ${sandbox.id} finished provisioning after delete/reset for chat ${chatId}; killing immediately`,
        );
        await sandbox.kill().catch(() => undefined);
        await sandbox.close().catch(() => undefined);
        throw createAbortError('Sandbox acquisition fenced by delete or reset');
      }

      this.logger.log(
        `Provisioned cold OpenSandbox ${sandbox.id} for chat ${chatId} in ${Date.now() - startedAt}ms`,
      );

      const session = this.wrapSession(chatId, sandbox);
      this.activeSessions.set(chatId, session);

      const record = await this.upsertSandboxRow(chatId, {
        containerId: sandbox.id,
        status: 'ready',
        errorMessage: null,
        previewPort: env.SANDBOX_DEV_PORT,
        lastActiveAt: new Date(),
      });

      void this.replenishWarmPool();
      return { record, session };
    } catch (error) {
      if (this.getEpoch(chatId) === epoch) {
        const message = error instanceof Error ? error.message : String(error);
        await this.upsertSandboxRow(chatId, {
          status: 'error',
          errorMessage: message,
        });
      }
      throw error;
    }
  }

  private async getAliveSessionOrThrow(chatId: string): Promise<OpenSandboxHarnessSession> {
    const cached = this.activeSessions.get(chatId);
    if (cached) {
      const healthy = await cached.underlyingSandbox.isHealthy().catch(() => false);
      if (healthy) return cached;
      await cached.underlyingSandbox.close().catch(() => undefined);
      this.activeSessions.delete(chatId);
    }

    const row = await this.getSandboxRow(chatId);
    if (!row?.containerId) {
      throw new NotFoundException('No sandbox provisioned for this chat yet');
    }

    try {
      const reconnected = await this.runtime.connectSandbox({
        sandboxId: row.containerId,
        readyTimeoutSeconds: 10,
      });
      const healthy = await reconnected.isHealthy().catch(() => false);
      if (!healthy) {
        await reconnected.close().catch(() => undefined);
        throw new Error('Sandbox health check returned false');
      }
      const session = this.wrapSession(chatId, reconnected);
      this.activeSessions.set(chatId, session);
      return session;
    } catch (error) {
      await this.upsertSandboxRow(chatId, {
        status: 'error',
        errorMessage:
          error instanceof Error ? error.message : 'Sandbox container is unreachable',
        agentSessionId: null,
        harnessResumeState: null,
      });
      throw new ServiceUnavailableException('Sandbox container died or is unreachable');
    }
  }

  private async checkLiveHealth(chatId: string, containerId: string): Promise<boolean> {
    const cached = this.activeSessions.get(chatId);
    if (cached && cached.id === containerId) {
      const healthy = await cached.underlyingSandbox.isHealthy().catch(() => false);
      if (healthy) return true;
      await cached.underlyingSandbox.close().catch(() => undefined);
      this.activeSessions.delete(chatId);
      return false;
    }

    try {
      const reconnected = await this.runtime.connectSandbox({
        sandboxId: containerId,
        readyTimeoutSeconds: 5,
      });
      const healthy = await reconnected.isHealthy().catch(() => false);
      if (healthy) {
        this.activeSessions.set(chatId, this.wrapSession(chatId, reconnected));
        return true;
      }
      await reconnected.close().catch(() => undefined);
      return false;
    } catch {
      return false;
    }
  }

  private wrapSession(chatId: string, sandbox: Sandbox): OpenSandboxHarnessSession {
    return new OpenSandboxHarnessSession({
      sandbox,
      defaultWorkingDirectory: env.SANDBOX_WORKSPACE_DIR,
      ports: [BRIDGE_PORT, env.SANDBOX_DEV_PORT],
      apiKey: env.OPENSANDBOX_API_KEY || undefined,
      opensandboxDomain: env.OPENSANDBOX_DOMAIN,
      onStop: async () => {
        await this.release(sandbox.id);
      },
      onDestroy: async () => {
        await this.destroyByChatId(chatId);
      },
    });
  }

  private getEpoch(chatId: string): number {
    return this.chatEpoch.get(chatId) ?? 0;
  }

  private bumpEpoch(chatId: string): number {
    const next = this.getEpoch(chatId) + 1;
    this.chatEpoch.set(chatId, next);
    return next;
  }

  private assertEpochUnchanged(chatId: string, expectedEpoch: number): void {
    if (this.getEpoch(chatId) !== expectedEpoch) {
      throw createAbortError('Sandbox acquisition fenced by delete or reset');
    }
  }

  private async upsertSandboxRow(
    chatId: string,
    patch: Partial<typeof sandboxes.$inferInsert>,
  ): Promise<SandboxRow> {
    const existing = await this.getSandboxRow(chatId);
    const now = new Date();
    if (existing) {
      const [updated] = await this.database.db
        .update(sandboxes)
        .set({ ...patch, updatedAt: now })
        .where(eq(sandboxes.chatId, chatId))
        .returning();
      if (!updated) throw new Error(`Failed to update sandbox for chat ${chatId}`);
      return updated;
    }

    const [created] = await this.database.db
      .insert(sandboxes)
      .values({
        chatId,
        status: 'creating',
        ...patch,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    if (!created) throw new Error(`Failed to insert sandbox for chat ${chatId}`);
    return created;
  }

  public toDto(row: SandboxRow): SandboxDto {
    return {
      id: row.id,
      chatId: row.chatId,
      containerId: row.containerId,
      status: row.status,
      errorMessage: row.errorMessage,
      agentSessionId: row.agentSessionId,
      previewPort: row.previewPort,
      lastActiveAt: row.lastActiveAt.toISOString(),
      snapshotKey: row.snapshotKey,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
