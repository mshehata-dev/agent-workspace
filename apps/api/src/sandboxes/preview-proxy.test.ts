import 'reflect-metadata';
import { createServer, type IncomingMessage } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { ChatSummaryDto } from '@agent-workspace/shared';
import type { Sandbox } from '@alibaba-group/opensandbox';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { AppModule } from '../app.module.js';
import { configureApp } from '../app.setup.js';
import { DatabaseService } from '../database/database.service.js';
import { chats, sandboxes } from '../database/schema.js';
import {
  extractChatIdFromPreviewUrl,
  findStaticHtmlEntry,
  getStaticMimeType,
  hasUnbundledModuleScript,
  parseCookieHeader,
  renderWaitingHtml,
  resolvePreviewChatId,
  stripPreviewPrefixAndInternalParams,
} from './preview-routing.js';
import { SandboxManager } from './sandbox-manager.service.js';
import { type SandboxRuntimeClient } from './sandbox-runtime.js';

describe('Preview routing helpers', () => {
  const sampleId = '11111111-1111-4111-8111-111111111111';

  it('parses cookies and extracts chat ID from URL, Referer, or fallback cookie', () => {
    expect(parseCookieHeader('foo=1; aw_preview_chat=abc%20def')).toEqual({
      foo: '1',
      aw_preview_chat: 'abc def',
    });

    expect(extractChatIdFromPreviewUrl(`/api/chats/${sampleId}/preview/src/App.tsx`)).toBe(
      sampleId,
    );
    expect(extractChatIdFromPreviewUrl(`/api/chats/${sampleId}/files`)).toBeNull();

    expect(
      resolvePreviewChatId({
        url: '/@vite/client',
        referer: `http://localhost:3005/api/chats/${sampleId}/preview/`,
      }),
    ).toBe(sampleId);

    expect(
      resolvePreviewChatId({
        url: '/assets/index.js',
        cookieHeader: `other=x; aw_preview_chat=${sampleId}`,
      }),
    ).toBe(sampleId);

    expect(
      resolvePreviewChatId({
        url: '/assets/index.js',
        cookieHeader: 'aw_preview_chat=not-a-uuid',
      }),
    ).toBeNull();
  });

  it('strips preview prefix and internal __aw_theme while keeping user query params', () => {
    expect(
      stripPreviewPrefixAndInternalParams(
        `/api/chats/${sampleId}/preview/?__aw_theme=dark`,
        sampleId,
      ),
    ).toEqual({
      targetUrl: '/',
      theme: 'dark',
    });

    expect(
      stripPreviewPrefixAndInternalParams(
        `/api/chats/${sampleId}/preview/items/42?__aw_theme=light&sort=asc`,
        sampleId,
      ),
    ).toEqual({
      targetUrl: '/items/42?sort=asc',
      theme: 'light',
    });
  });

  it('renders theme-synced auto-refresh waiting HTML cleanly', () => {
    const darkHtml = renderWaitingHtml({
      theme: 'dark',
      title: 'Booting <Vite> & App',
      message: 'Installing deps',
    });
    expect(darkHtml).toContain('color-scheme: dark');
    expect(darkHtml).toContain('#0f1115');
    expect(darkHtml).toContain('<meta http-equiv="refresh" content="2" />');
    expect(darkHtml).toContain('Booting &lt;Vite&gt; &amp; App');

    expect(getStaticMimeType('app.js')).toContain('application/javascript');
    expect(getStaticMimeType('style.css')).toContain('text/css');
    expect(hasUnbundledModuleScript('<script type="module" src="/src/main.tsx"></script>')).toBe(
      true,
    );
    expect(hasUnbundledModuleScript('<script src="app.js"></script>')).toBe(false);
    expect(
      findStaticHtmlEntry([
        { name: 'hello.html', path: 'hello.html', type: 'file', size: 10 },
      ]),
    ).toBe('hello.html');
    expect(
      findStaticHtmlEntry([
        { name: 'vite.config.js', path: 'vite.config.js', type: 'file', size: 10 },
        { name: 'index.html', path: 'index.html', type: 'file', size: 10 },
      ]),
    ).toBeNull();
  });
});

describe('PreviewProxyService HTTP, root-asset, and WebSocket HMR integration', () => {
  let app: INestApplication;
  let database: DatabaseService;
  let baseUrl = '';
  let apiPort = 0;
  let upstreamServer: ReturnType<typeof createServer>;
  let upstreamWss: WebSocketServer;
  let upstreamPort = 0;
  let recordedRequests: Array<{
    method: string;
    url: string;
    host?: string;
    origin?: string;
    body: string;
  }> = [];
  const createdChatIds = new Set<string>();

  beforeAll(async () => {
    upstreamServer = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        recordedRequests.push({
          method: req.method ?? 'GET',
          url: req.url ?? '/',
          host: req.headers.host,
          body,
        });

        const rawPath = req.url ?? '/';
        const proxiedSubpath = rawPath.replace(/^\/proxy\/[^/]+\/\d+/, '') || '/';
        if (proxiedSubpath === '/hello?foo=bar') {
          res.writeHead(200, { 'content-type': 'text/plain' });
          res.end(`upstream-ok host=${req.headers.host}`);
          return;
        }
        if (proxiedSubpath === '/echo' && req.method === 'POST') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ echoed: JSON.parse(body || '{}') }));
          return;
        }
        if (proxiedSubpath === '/@vite/client') {
          res.writeHead(200, { 'content-type': 'application/javascript' });
          res.end('console.log("vite-hmr-ready");');
          return;
        }
        if (proxiedSubpath === '/backend-down') {
          res.writeHead(502, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              code: 'BACKEND_RESPONSE_FAILED',
              message:
                'The backend sandbox host.docker.internal:59682 dropped the connection.',
            }),
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<html><body>Mock Vite App</body></html>');
      });
    });

    upstreamWss = new WebSocketServer({ server: upstreamServer });
    upstreamWss.on('connection', (ws, req: IncomingMessage) => {
      recordedRequests.push({
        method: 'WS',
        url: req.url ?? '/',
        host: req.headers.host,
        origin: req.headers.origin,
        body: '',
      });
      ws.on('message', (data) => {
        ws.send(`hmr-ack:${data.toString()}`);
      });
    });

    await new Promise<void>((resolve) => {
      upstreamServer.listen(0, '127.0.0.1', () => {
        const addr = upstreamServer.address() as { port: number };
        upstreamPort = addr.port;
        resolve();
      });
    });

    // Build custom AppModule override that uses a lightweight mock runtime pointing to upstreamPort
    app = await NestFactory.create(AppModule, { logger: false });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    const addr = app.getHttpServer().address() as { port: number };
    apiPort = addr.port;
    baseUrl = `http://127.0.0.1:${apiPort}/api`;
    database = app.get(DatabaseService);

    // Inject mock active sandbox session into SandboxManager for preview target lookup
    const sandboxManager = app.get(SandboxManager);
    const fakeRuntime: SandboxRuntimeClient = {
      createSandbox: vi.fn(),
      connectSandbox: vi.fn().mockImplementation(async ({ sandboxId }) => ({
        id: sandboxId,
        isHealthy: async () => true,
        close: async () => undefined,
        kill: async () => undefined,
        getEndpoint: async () => ({
          endpoint: `127.0.0.1:${upstreamPort}/proxy/${sandboxId}/8080`,
        }),
      }) as unknown as Sandbox),
      killSandbox: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    };
    (sandboxManager as unknown as { runtime: SandboxRuntimeClient }).runtime = fakeRuntime;
  });

  afterEach(async () => {
    recordedRequests = [];
    for (const chatId of createdChatIds) {
      await database.db.delete(chats).where(eq(chats.id, chatId));
    }
    createdChatIds.clear();
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    await new Promise<void>((resolve) => upstreamWss.close(() => resolve()));
    await new Promise<void>((resolve) => upstreamServer.close(() => resolve()));
  });

  it('serves theme-aware waiting HTML when sandbox is not ready and JSON 502 on asset misses', async () => {
    const createRes = await fetch(`${baseUrl}/chats`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Waiting Card Test' }),
    });
    const chat = (await createRes.json()) as ChatSummaryDto;
    createdChatIds.add(chat.id);

    const previewRes = await fetch(
      `${baseUrl}/chats/${chat.id}/preview/?__aw_theme=dark`,
      { headers: { accept: 'text/html' } },
    );
    expect(previewRes.status).toBe(503);
    expect(previewRes.headers.get('content-type')).toContain('text/html');
    const html = await previewRes.text();
    expect(html).toContain('data-aw-waiting="true"');
    expect(html).toContain('color-scheme: dark');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('Starting your workspace');
    expect(html).not.toMatch(/sandbox|container|dev server|port\s*8080/i);

    const assetRes = await fetch(`${baseUrl}/chats/${chat.id}/preview/assets/app.js`, {
      headers: { accept: 'application/javascript' },
    });
    expect(assetRes.status).toBe(502);
    expect(await assetRes.json()).toMatchObject({
      message: 'App preview is not ready yet',
    });
  });

  it('proxies HTTP subpaths, POST bodies, root assets via cookie, and WebSocket HMR upgrades', async () => {
    const createRes = await fetch(`${baseUrl}/chats`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Live Proxy Test' }),
    });
    const chat = (await createRes.json()) as ChatSummaryDto;
    createdChatIds.add(chat.id);

    await database.db.insert(sandboxes).values({
      chatId: chat.id,
      containerId: 'sbx-preview-1',
      status: 'ready',
      previewPort: 8080,
    });

    // 1. Subpath GET with internal __aw_theme stripped + aw_preview_chat cookie issued
    const res1 = await fetch(
      `${baseUrl}/chats/${chat.id}/preview/hello?__aw_theme=dark&foo=bar`,
    );
    expect(res1.status).toBe(200);
    expect(await res1.text()).toBe('upstream-ok host=localhost:8080');

    const setCookieHeader = res1.headers.get('set-cookie') ?? '';
    expect(setCookieHeader).toContain(`aw_preview_chat=${chat.id}`);

    // 2. POST JSON through subpath controller route
    const postRes = await fetch(`${baseUrl}/chats/${chat.id}/preview/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ count: 7 }),
    });
    expect(postRes.status).toBe(200);
    expect(await postRes.json()).toEqual({ echoed: { count: 7 } });

    // 3. Root-relative Vite asset request resolved via aw_preview_chat cookie
    const rootAssetRes = await fetch(`http://127.0.0.1:${apiPort}/@vite/client`, {
      headers: { cookie: `aw_preview_chat=${chat.id}` },
    });
    expect(rootAssetRes.status).toBe(200);
    expect(await rootAssetRes.text()).toBe('console.log("vite-hmr-ready");');

    // Verify upstream received OpenSandbox proxy prefix + rewritten localhost:8080 Host
    expect(recordedRequests[0]).toMatchObject({
      method: 'GET',
      url: '/proxy/sbx-preview-1/8080/hello?foo=bar',
      host: 'localhost:8080',
    });
    expect(recordedRequests[2]).toMatchObject({
      method: 'GET',
      url: '/proxy/sbx-preview-1/8080/@vite/client',
      host: 'localhost:8080',
    });

    // 4. WebSocket Vite HMR upgrade routed via cookie + rewritten Host/Origin
    const wsReply = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${apiPort}/`, {
        headers: { cookie: `aw_preview_chat=${chat.id}` },
      });
      ws.on('open', () => ws.send('ping-hmr'));
      ws.on('message', (data) => {
        ws.close();
        resolve(data.toString());
      });
      ws.on('error', reject);
    });
    expect(wsReply).toBe('hmr-ack:ping-hmr');

    const wsRecord = recordedRequests.find((r) => r.method === 'WS');
    expect(wsRecord).toMatchObject({
      method: 'WS',
      url: '/proxy/sbx-preview-1/8080/',
      host: 'localhost:8080',
      origin: 'http://localhost:8080',
    });

    // 5. Upstream OpenSandbox 502 BACKEND_RESPONSE_FAILED becomes calm 503 waiting HTML
    const waitingRes = await fetch(
      `${baseUrl}/chats/${chat.id}/preview/backend-down?__aw_theme=dark`,
      { headers: { accept: 'text/html', 'sec-fetch-dest': 'iframe' } },
    );
    expect(waitingRes.status).toBe(503);
    expect(waitingRes.headers.get('content-type')).toContain('text/html');
    const waitingBody = await waitingRes.text();
    expect(waitingBody).toContain('Preparing your app preview');
    expect(waitingBody).not.toContain('BACKEND_RESPONSE_FAILED');
    expect(waitingBody).not.toMatch(/sandbox|container|dev server|port\s*8080/i);

    const assetDownRes = await fetch(
      `${baseUrl}/chats/${chat.id}/preview/backend-down`,
      { headers: { accept: '*/*' } },
    );
    expect(assetDownRes.status).toBe(502);
    expect(await assetDownRes.json()).toMatchObject({
      message: 'App preview is not ready yet',
    });

    // 6. preview-status reports live when upstream app port responds
    const statusRes = await fetch(`${baseUrl}/chats/${chat.id}/preview-status`);
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toEqual({ mode: 'live', entryFile: null });
  });

  it('falls back to static HTML preview when port is closed and skips preview for text-only chats', async () => {
    const sandboxManager = app.get(SandboxManager);
    const originalRuntime = (sandboxManager as unknown as { runtime: SandboxRuntimeClient }).runtime;
    const filesBySandbox: Record<string, Record<string, string>> = {
      'sbx-static-1': {
        '/workspace/hello.html': '<h1>Static Greeting</h1><link rel="stylesheet" href="/style.css">',
        '/workspace/style.css': 'body { color: teal; }',
      },
      'sbx-text-1': {
        '/workspace/story.txt': 'Once upon a time in Kepler-442.',
      },
    };

    (sandboxManager as unknown as { runtime: SandboxRuntimeClient }).runtime = {
      ...originalRuntime,
      connectSandbox: vi.fn().mockImplementation(async ({ sandboxId }) => {
        const tree = Object.entries(filesBySandbox[sandboxId] ?? {}).map(([abs, body]) => ({
          name: abs.replace('/workspace/', ''),
          path: abs.replace('/workspace/', ''),
          type: 'file',
          size: body.length,
        }));
        return {
          id: sandboxId,
          isHealthy: async () => true,
          close: async () => undefined,
          kill: async () => undefined,
          getEndpoint: async () => ({ endpoint: '127.0.0.1:1' }),
          commands: {
            run: vi.fn().mockImplementation(
              async (
                _cmd: string,
                _opts: unknown,
                handlers: { onStdout?: (msg: { text: string }) => void },
              ) => {
                handlers.onStdout?.({ text: JSON.stringify(tree) });
                return { exitCode: 0 };
              },
            ),
            interrupt: vi.fn(),
          },
          files: {
            readBytes: vi.fn().mockImplementation(async (absPath: string) => {
              const content = filesBySandbox[sandboxId]?.[absPath];
              if (content == null) {
                throw new Error('404 not found');
              }
              return new TextEncoder().encode(content);
            }),
          },
        } as unknown as Sandbox;
      }),
    };

    try {
      const staticChatRes = await fetch(`${baseUrl}/chats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Static HTML Chat' }),
      });
      const staticChat = (await staticChatRes.json()) as ChatSummaryDto;
      createdChatIds.add(staticChat.id);

      await database.db.insert(sandboxes).values({
        chatId: staticChat.id,
        containerId: 'sbx-static-1',
        status: 'ready',
        previewPort: 8080,
      });

      const staticStatus = await fetch(`${baseUrl}/chats/${staticChat.id}/preview-status`);
      expect(staticStatus.status).toBe(200);
      expect(await staticStatus.json()).toEqual({ mode: 'static', entryFile: 'hello.html' });

      const staticHtml = await fetch(`${baseUrl}/chats/${staticChat.id}/preview/`, {
        headers: { accept: 'text/html' },
      });
      expect(staticHtml.status).toBe(200);
      expect(staticHtml.headers.get('x-aw-preview-mode')).toBe('static');
      expect(await staticHtml.text()).toContain('<h1>Static Greeting</h1>');

      const staticCss = await fetch(`${baseUrl}/chats/${staticChat.id}/preview/style.css`);
      expect(staticCss.status).toBe(200);
      expect(staticCss.headers.get('content-type')).toContain('text/css');
      expect(await staticCss.text()).toContain('color: teal');

      const textChatRes = await fetch(`${baseUrl}/chats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Story Text Chat' }),
      });
      const textChat = (await textChatRes.json()) as ChatSummaryDto;
      createdChatIds.add(textChat.id);

      await database.db.insert(sandboxes).values({
        chatId: textChat.id,
        containerId: 'sbx-text-1',
        status: 'ready',
        previewPort: 8080,
      });

      const textStatus = await fetch(`${baseUrl}/chats/${textChat.id}/preview-status`);
      expect(textStatus.status).toBe(200);
      expect(await textStatus.json()).toEqual({ mode: 'none', entryFile: null });
    } finally {
      (sandboxManager as unknown as { runtime: SandboxRuntimeClient }).runtime = originalRuntime;
    }
  });
});
