import { Controller, Get, Inject, Optional } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { REDIS_HEALTH_PROBE, type HealthProbe } from './health.types.js';

@Controller('health')
export class HealthController {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Optional() @Inject(REDIS_HEALTH_PROBE) private readonly redisProbe?: HealthProbe,
  ) {}

  @Get()
  async getHealth(): Promise<{
    status: 'ok' | 'degraded';
    postgres: boolean;
    redis: boolean | null;
    timestamp: string;
  }> {
    const [postgres, redis] = await Promise.all([
      this.database.ping(),
      this.redisProbe ? this.redisProbe.ping() : Promise.resolve(null),
    ]);

    return {
      status: postgres && (redis ?? true) ? 'ok' : 'degraded',
      postgres,
      redis,
      timestamp: new Date().toISOString(),
    };
  }
}
