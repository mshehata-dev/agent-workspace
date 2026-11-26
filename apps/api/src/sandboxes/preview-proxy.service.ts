import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import httpProxy from 'http-proxy';
import {
  extractChatIdFromPreviewUrl,
  isLikelyDocumentRequest,
  parseCookieHeader,
  PREVIEW_CHAT_COOKIE,
  PREVIEW_THEME_COOKIE,
  renderWaitingHtml,
  resolvePreviewChatId,
  stripPreviewPrefixAndInternalParams,
  toWebSocketTargetUrl,
  type PreviewTheme,
} from './preview-routing.js';
import { SandboxManager } from './sandbox-manager.service.js';

interface PreviewRequestContext {
  chatId: string;
  targetUrl: string;
  resolvedTheme: PreviewTheme | null;
  port: number;
}

/**
 * Reverse-proxies HTTP traffic and Vite HMR WebSocket upgrades from the API
 * origin into each chat's isolated OpenSandbox dev server (`localhost:8080`).
 */
@Injectable()
export class PreviewProxyService implements OnModuleDestroy {
  private readonly logger = new Logger(PreviewProxyService.name);
  private readonly proxy: httpProxy<IncomingMessage, ServerResponse>;
  private readonly requestContext = new WeakMap<IncomingMessage, PreviewRequestContext>();

  constructor(@Inject(SandboxManager) private readonly sandboxManager: SandboxManager) {
    this.proxy = httpProxy.createProxyServer<IncomingMessage, ServerResponse>({
      // Preserve path + explicitly rewrite Host header to satisfy Vite host checks.
      changeOrigin: false,
      ws: true,
      xfwd: false,
      selfHandleResponse: true,
    });

    this.proxy.on('proxyRes', (proxyRes, req, res) => {
      const expressRes = res as Response;
      const meta = this.requestContext.get(req);
      const status = proxyRes.statusCode ?? 502;
      const contentType = String(proxyRes.headers['content-type'] ?? '').toLowerCase();

      // OpenSandbox returns HTTP 502 JSON (`BACKEND_RESPONSE_FAILED`) when the
      // container is healthy but no app server is listening on port 8080 yet.
      const isUpstreamUnavailable =
        status === 502 ||
        status === 504 ||
        (status === 503 && contentType.includes('application/json'));

      if (isUpstreamUnavailable && meta && !expressRes.headersSent) {
        proxyRes.resume();
        void this.handleUpstreamUnavailable(
          req as Request,
          expressRes,
          meta.chatId,
          meta.targetUrl,
          meta.resolvedTheme,
        );
        return;
      }

      if (!expressRes.headersSent) {
        expressRes.writeHead(status, proxyRes.headers);
      }
      proxyRes.pipe(expressRes);
    });

    // If Nest/Express already parsed req.body for a controller-matched route,
    // forward the serialized body onto the upstream proxy request so POSTs work cleanly.
    this.proxy.on('proxyReq', (proxyReq, req) => {
      const expressReq = req as IncomingMessage & {
        body?: unknown;
        readableEnded?: boolean;
      };
      if (!expressReq.readableEnded || expressReq.body === undefined) return;
      if (expressReq.method === 'GET' || expressReq.method === 'HEAD') return;

      const contentType = String(proxyReq.getHeader('content-type') ?? '');
      if (!contentType.includes('application/json')) return;

      const payload = JSON.stringify(expressReq.body);
      proxyReq.setHeader('content-length', Buffer.byteLength(payload));
      proxyReq.write(payload);
    });
  }

  onModuleDestroy(): void {
    this.proxy.close();
  }

  /**
   * Express middleware mounted before Nest routes to forward root-relative
   * assets (`/@vite/client`, `/src/*`, `/assets/*`) from a previewed iframe back
   * to the active sandbox using `Referer` or the `aw_preview_chat` cookie.
   */
  createRootAssetMiddleware() {
    return (req: Request, res: Response, next: NextFunction): void => {
      const rawUrl = req.originalUrl || req.url || '/';
      if (rawUrl === '/api' || rawUrl.startsWith('/api/')) {
        next();
        return;
      }

      const chatId = resolvePreviewChatId({
        url: rawUrl,
        referer: req.headers.referer,
        cookieHeader: req.headers.cookie,
      });

      if (!chatId) {
        next();
        return;
      }

      void this.handleHttpPreview(req, res, chatId);
    };
  }

  async handleHttpPreview(
    req: Request,
    res: Response,
    explicitChatId?: string,
  ): Promise<void> {
    const rawUrl = req.originalUrl || req.url || '/';
    const chatId =
      explicitChatId ??
      resolvePreviewChatId({
        url: rawUrl,
        referer: req.headers.referer,
        cookieHeader: req.headers.cookie,
      });

    if (!chatId) {
      res.status(404).json({ message: 'No active preview matched this request' });
      return;
    }

    const { targetUrl, theme: queryTheme } = stripPreviewPrefixAndInternalParams(
      rawUrl,
      chatId,
    );
    const cookies = parseCookieHeader(req.headers.cookie);
    const cookieTheme =
      cookies[PREVIEW_THEME_COOKIE] === 'dark' || cookies[PREVIEW_THEME_COOKIE] === 'light'
        ? (cookies[PREVIEW_THEME_COOKIE] as PreviewTheme)
        : null;
    const resolvedTheme = queryTheme ?? cookieTheme;

    const isRootEntry = extractChatIdFromPreviewUrl(rawUrl) !== null;
    if (isRootEntry) {
      const setCookies = [
        `${PREVIEW_CHAT_COOKIE}=${encodeURIComponent(chatId)}; Path=/; SameSite=Lax; HttpOnly`,
      ];
      if (queryTheme) {
        setCookies.push(
          `${PREVIEW_THEME_COOKIE}=${encodeURIComponent(queryTheme)}; Path=/; SameSite=Lax; HttpOnly`,
        );
      }
      res.setHeader('Set-Cookie', setCookies);
    }

    let target: { targetUrl: string; headers: Record<string, string>; port: number };
    try {
      target = await this.sandboxManager.getPreviewTarget(chatId);
    } catch {
      this.respondNotReady(req, res, targetUrl, resolvedTheme, 'Starting your workspace...');
      return;
    }

    req.url = targetUrl;
    req.headers.host = `localhost:${target.port}`;
    this.requestContext.set(req, {
      chatId,
      targetUrl,
      resolvedTheme,
      port: target.port,
    });

    this.proxy.web(
      req,
      res,
      {
        target: target.targetUrl,
        headers: {
          ...target.headers,
          host: `localhost:${target.port}`,
        },
        ignorePath: false,
      },
      (err) => {
        if (res.headersSent) {
          if (!res.writableEnded) res.end();
          return;
        }
        this.logger.debug(
          `Preview proxy upstream wait for chat ${chatId} (${targetUrl}): ${err.message}`,
        );
        void this.handleUpstreamUnavailable(
          req,
          res,
          chatId,
          targetUrl,
          resolvedTheme,
        );
      },
    );
  }

  async handleWebSocketUpgrade(
    req: IncomingMessage,
    socket: Socket,
    head: Buffer,
  ): Promise<boolean> {
    const rawUrl = req.url || '/';
    const chatId = resolvePreviewChatId({
      url: rawUrl,
      referer: req.headers.referer,
      cookieHeader: req.headers.cookie,
    });

    if (!chatId) {
      return false;
    }

    let target: { targetUrl: string; headers: Record<string, string>; port: number };
    try {
      target = await this.sandboxManager.getPreviewTarget(chatId);
    } catch {
      socket.destroy();
      return true;
    }

    const { targetUrl } = stripPreviewPrefixAndInternalParams(rawUrl, chatId);
    req.url = targetUrl;
    req.headers.host = `localhost:${target.port}`;
    req.headers.origin = `http://localhost:${target.port}`;

    this.proxy.ws(
      req,
      socket,
      head,
      {
        target: toWebSocketTargetUrl(target.targetUrl),
        headers: {
          ...target.headers,
          host: `localhost:${target.port}`,
          origin: `http://localhost:${target.port}`,
        },
        ignorePath: false,
      },
      (err) => {
        this.logger.debug(`Preview WS proxy error for chat ${chatId}: ${err.message}`);
        if (!socket.destroyed) {
          socket.destroy();
        }
      },
    );

    return true;
  }

  private async handleUpstreamUnavailable(
    req: Request,
    res: Response,
    chatId: string,
    targetUrl: string,
    theme: PreviewTheme | null,
  ): Promise<void> {
    try {
      const staticAsset = await this.sandboxManager.resolveStaticPreviewAsset(
        chatId,
        targetUrl,
      );
      if (res.headersSent || res.writableEnded) return;
      if (staticAsset) {
        res.status(200);
        res.setHeader('Content-Type', staticAsset.contentType);
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Aw-Preview-Mode', 'static');
        res.send(Buffer.from(staticAsset.bytes));
        return;
      }
    } catch {
      // Fall through to waiting state when static preview is unavailable
    }

    if (res.headersSent || res.writableEnded) return;
    this.respondNotReady(
      req,
      res,
      targetUrl,
      theme,
      'Preparing your app preview...',
      'Your workspace is ready, and your app is starting up.',
    );
  }

  private respondNotReady(
    req: Request,
    res: Response,
    targetUrl: string,
    theme: PreviewTheme | null,
    title: string,
    message = 'Preview updates automatically as soon as your app is ready.',
  ): void {
    const wantsHtml = isLikelyDocumentRequest({
      url: targetUrl,
      acceptHeader: req.headers.accept,
      secFetchDest:
        typeof req.headers['sec-fetch-dest'] === 'string'
          ? req.headers['sec-fetch-dest']
          : undefined,
    });

    res.setHeader('Cache-Control', 'no-store');
    if (wantsHtml) {
      res.status(503);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(renderWaitingHtml({ theme, title, message }));
      return;
    }

    res.status(502).json({
      message: 'App preview is not ready yet',
    });
  }
}
