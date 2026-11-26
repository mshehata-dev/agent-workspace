import type { IncomingMessage, Server } from 'node:http';
import type { Socket } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { env } from './config/env.js';
import { PreviewProxyService } from './sandboxes/preview-proxy.service.js';

/** Applies global routing prefix, CORS origins, preview proxy hooks, and shutdown hooks. */
export function configureApp(app: INestApplication): void {
  app.setGlobalPrefix('api');

  const allowedOrigins = Array.from(
    new Set([env.WEB_ORIGIN, 'http://localhost:5173', 'http://127.0.0.1:5173']),
  );

  app.enableCors({
    origin: allowedOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  });

  const previewProxy = app.get(PreviewProxyService, { strict: false });
  if (previewProxy) {
    app.use(previewProxy.createRootAssetMiddleware());

    const httpServer = app.getHttpServer() as Server;
    httpServer.on('upgrade', (req: IncomingMessage, socket: Socket, head: Buffer) => {
      void previewProxy
        .handleWebSocketUpgrade(req, socket, head)
        .then((handled) => {
          if (!handled && !socket.destroyed) {
            socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
            socket.destroy();
          }
        })
        .catch(() => {
          if (!socket.destroyed) {
            socket.destroy();
          }
        });
    });
  }

  app.enableShutdownHooks();
}
