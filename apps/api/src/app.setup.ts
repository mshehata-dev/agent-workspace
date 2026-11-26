import type { INestApplication } from '@nestjs/common';
import { env } from './config/env.js';

/** Applies global routing prefix, CORS origins, and NestJS shutdown hooks. */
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

  app.enableShutdownHooks();
}
