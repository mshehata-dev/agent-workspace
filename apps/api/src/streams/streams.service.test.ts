import { EventEmitter } from 'node:events';
import type { Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import type { RedisService } from './redis.service.js';
import { StreamsService } from './streams.service.js';

function createFakeRedisService(): RedisService {
  const client = {
    defineCommand: vi.fn(),
    publish: vi.fn(),
    set: vi.fn(),
    get: vi.fn(),
    incr: vi.fn(),
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn(),
  };
  return {
    publisher: client,
    subscriber: client,
  } as unknown as RedisService;
}

class MockExpressResponse extends EventEmitter {
  public statusCode = 0;
  public headers: Record<string, string> = {};
  public chunks: string[] = [];
  public writableEnded = false;
  public flushed = false;

  status(code: number): this {
    this.statusCode = code;
    return this;
  }

  setHeader(name: string, value: string): void {
    this.headers[name.toLowerCase()] = value;
  }

  flushHeaders(): void {
    this.flushed = true;
  }

  write(chunk: string): boolean {
    this.chunks.push(chunk);
    return true;
  }

  end(): void {
    this.writableEnded = true;
  }
}

describe('StreamsService SSE piping', () => {
  it('sets SSE headers, pipes chunks, and closes cleanly', async () => {
    const service = new StreamsService(createFakeRedisService());
    const res = new MockExpressResponse();

    const stream = new ReadableStream<string>({
      start(controller) {
        controller.enqueue('data: {"type":"start"}\n\n');
        controller.enqueue('data: {"type":"finish"}\n\n');
        controller.close();
      },
    });

    await service.pipeToExpressResponse(stream, res as unknown as Response, 0);

    expect(res.statusCode).toBe(200);
    expect(res.flushed).toBe(true);
    expect(res.headers['content-type']).toBe('text/event-stream; charset=utf-8');
    expect(res.headers['x-accel-buffering']).toBe('no');
    expect(res.headers['x-vercel-ai-ui-message-stream']).toBe('v1');
    expect(res.chunks.join('')).toBe(
      'data: {"type":"start"}\n\ndata: {"type":"finish"}\n\n',
    );
    expect(res.writableEnded).toBe(true);
  });

  it('emits keepalive comments when idle on frame boundary without splitting incomplete frames', async () => {
    const service = new StreamsService(createFakeRedisService());
    const res = new MockExpressResponse();

    let streamController!: ReadableStreamDefaultController<string>;
    const stream = new ReadableStream<string>({
      start(controller) {
        streamController = controller;
      },
    });

    const pipePromise = service.pipeToExpressResponse(
      stream,
      res as unknown as Response,
      15,
    );

    // Wait while stream is idle before first chunk -> should emit keepalives
    await new Promise((resolve) => setTimeout(resolve, 45));
    const keepalivesBeforeData = res.chunks.filter((c) => c === ': keepalive\n\n').length;
    expect(keepalivesBeforeData).toBeGreaterThanOrEqual(1);

    // Push partial frame without \n\n -> keepalive must NOT split the frame
    streamController.enqueue('data: {"partial":');
    await new Promise((resolve) => setTimeout(resolve, 35));
    const afterPartial = res.chunks.join('');
    expect(afterPartial.endsWith('data: {"partial":')).toBe(true);

    // Finish frame and close
    streamController.enqueue('true}\n\n');
    streamController.close();
    await pipePromise;

    expect(res.chunks.join('')).toContain('data: {"partial":true}\n\n');
  });

  it('cancels stream reader when client closes response early', async () => {
    const service = new StreamsService(createFakeRedisService());
    const res = new MockExpressResponse();
    const onCancel = vi.fn();

    const stream = new ReadableStream<string>({
      cancel() {
        onCancel();
      },
    });

    const pipePromise = service.pipeToExpressResponse(
      stream,
      res as unknown as Response,
      100,
    );

    res.emit('close');
    await pipePromise;

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(res.writableEnded).toBe(true);
  });
});
