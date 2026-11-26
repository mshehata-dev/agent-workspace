import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Response } from 'express';
import {
  createResumableStreamContext,
  type ResumableStreamContext,
} from 'resumable-stream/ioredis';
import { RedisService } from './redis.service.js';

const DEFAULT_KEEPALIVE_INTERVAL_MS = 10_000;

/**
 * Wraps Vercel's Redis-backed `resumable-stream` context and pipes
 * AI SDK UI Message SSE streams safely to Express HTTP responses.
 */
@Injectable()
export class StreamsService {
  private readonly logger = new Logger(StreamsService.name);
  private readonly context: ResumableStreamContext;

  constructor(@Inject(RedisService) private readonly redisService: RedisService) {
    this.context = createResumableStreamContext({
      keyPrefix: 'agent-workspace:stream',
      waitUntil: null,
      publisher: this.redisService.publisher,
      subscriber: this.redisService.subscriber,
    });
  }

  async createStream(
    streamId: string,
    makeStream: () => ReadableStream<string>,
  ): Promise<ReadableStream<string> | null> {
    return this.context.createNewResumableStream(streamId, makeStream);
  }

  async resumeStream(streamId: string): Promise<ReadableStream<string> | null> {
    const resumed = await this.context.resumeExistingStream(streamId);
    return resumed ?? null;
  }

  async hasStream(streamId: string): Promise<null | true | 'DONE'> {
    return this.context.hasExistingStream(streamId);
  }

  /**
   * Streams SSE chunks to an Express response with periodic SSE comment
   * keepalives emitted only on frame boundaries (`\n\n`) so cold sandbox startup
   * cannot time out or corrupt split SSE frames.
   */
  async pipeToExpressResponse(
    stream: ReadableStream<string>,
    res: Response,
    keepaliveIntervalMs = DEFAULT_KEEPALIVE_INTERVAL_MS,
  ): Promise<void> {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('x-vercel-ai-ui-message-stream', 'v1');
    res.flushHeaders?.();

    const reader = stream.getReader();
    let closed = false;
    let endsAtFrameBoundary = true;

    const cleanupTimers = (timer: NodeJS.Timeout | null) => {
      if (timer) {
        clearInterval(timer);
      }
    };

    const heartbeatTimer =
      keepaliveIntervalMs > 0
        ? setInterval(() => {
            if (closed || res.writableEnded || !endsAtFrameBoundary) return;
            res.write(': keepalive\n\n');
          }, keepaliveIntervalMs)
        : null;
    heartbeatTimer?.unref?.();

    const onClose = () => {
      closed = true;
      cleanupTimers(heartbeatTimer);
      void reader.cancel().catch(() => undefined);
    };
    res.on('close', onClose);

    try {
      while (!closed) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || closed) continue;
        endsAtFrameBoundary = value.endsWith('\n\n');
        res.write(value);
      }
    } catch (error) {
      if (!closed) {
        this.logger.warn(
          `SSE stream write interrupted: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } finally {
      closed = true;
      cleanupTimers(heartbeatTimer);
      res.off('close', onClose);
      if (!res.writableEnded) {
        res.end();
      }
    }
  }
}
