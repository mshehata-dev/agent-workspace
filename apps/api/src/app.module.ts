import { Module } from '@nestjs/common';
import { ChatsModule } from './chats/chats.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HarnessModule } from './harness/harness.module.js';
import { HealthController } from './health/health.controller.js';
import { StreamsModule } from './streams/streams.module.js';

@Module({
  imports: [DatabaseModule, StreamsModule, HarnessModule, ChatsModule],
  controllers: [HealthController],
  providers: [],
})
export class AppModule {}
