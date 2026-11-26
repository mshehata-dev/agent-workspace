import type { IncomingMessage } from 'node:http';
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

/**
 * Reverse-proxies HTTP traffic and Vite HMR WebSocket upgrades from the API
 * origin into each chat's isolated OpenSandbox dev server (`localhost:8080`).
 */
@Injectable()
export class PreviewProxyService implements OnModuleDestroy {
  private readonly logger = new Logger(PreviewProxyService.name);
  private readonly proxy: ReturnType<typeof httpProxy.createProxyServer>;

  constructor(@Inject(SandboxManager) private readonly sandboxManager: SandboxManager) {
    this.proxy = httpProxy.createProxyServer({
      // Preserve path + explicitly rewrite Host header to satisfy Vite host checks.
      changeOrigin: false,
      ws: true,
      xfwd: false,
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
      res.status(404).json({ message: 'No preview sandbox matched this request' });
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
      this.respondNotReady(req, res, targetUrl, resolvedTheme, 'Starting sandbox preview...');
      return;
    }

    req.url = targetUrl;
    req.headers.host = `localhost:${target.port}`;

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
        this.respondNotReady(
          req,
          res,
          targetUrl,
          resolvedTheme,
          'Waiting for dev server in sandbox...',
          `The sandbox container is ready, and we're waiting for a server on port ${target.port}.`,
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

  private respondNotReady(
    req: Request,
    res: Response,
    targetUrl: string,
    theme: PreviewTheme | null,
    title: string,
    message = 'Preview refreshes automatically as soon as the container dev server responds.',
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
      message: 'Sandbox preview dev server is not listening yet',
    });
  }
}
