import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import type { HealthProbe } from '../health/health.types.js';

/**
 * Manages dedicated ioredis clients for general commands/publishing
 * and Pub/Sub subscriptions (Redis requires isolated connections in subscribe mode).
 */
@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy, HealthProbe {
  private readonly logger = new Logger(RedisService.name);
  public readonly publisher: Redis;
  public readonly subscriber: Redis;

  constructor() {
    const options = {
      maxRetriesPerRequest: null,
      lazyConnect: true,
    };
    this.publisher = new Redis(env.REDIS_URL, options);
    this.subscriber = new Redis(env.REDIS_URL, options);

    this.publisher.on('error', (err) => {
      this.logger.error(`Redis publisher error: ${err.message}`);
    });
    this.subscriber.on('error', (err) => {
      this.logger.error(`Redis subscriber error: ${err.message}`);
    });
  }

  async onModuleInit(): Promise<void> {
    await Promise.all([this.publisher.connect(), this.subscriber.connect()]);
    this.logger.log('Connected Redis publisher and subscriber clients');
  }

  async ping(): Promise<boolean> {
    try {
      const pong = await this.publisher.ping();
      return pong === 'PONG';
    } catch (error) {
      this.logger.warn(
        `Redis health check failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.allSettled([this.closeClient(this.publisher), this.closeClient(this.subscriber)]);
  }

  private async closeClient(client: Redis): Promise<void> {
    if (client.status === 'end') return;
    if (client.status === 'ready' || client.status === 'connect') {
      await client.quit();
      return;
    }
    client.disconnect();
  }
}
