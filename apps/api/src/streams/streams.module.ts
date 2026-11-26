import { Global, Module } from '@nestjs/common';
import { ChatsModule } from '../chats/chats.module.js';
import { REDIS_HEALTH_PROBE } from '../health/health.types.js';
import { RedisService } from './redis.service.js';
import { StreamsController } from './streams.controller.js';
import { StreamsService } from './streams.service.js';

@Global()
@Module({
  imports: [ChatsModule],
  controllers: [StreamsController],
  providers: [
    RedisService,
    StreamsService,
    {
      provide: REDIS_HEALTH_PROBE,
      useExisting: RedisService,
    },
  ],
  exports: [RedisService, StreamsService, REDIS_HEALTH_PROBE],
})
export class StreamsModule {}
