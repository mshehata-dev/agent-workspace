import { Module } from '@nestjs/common';
import { ChatsModule } from './chats/chats.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HarnessModule } from './harness/harness.module.js';
import { HealthController } from './health/health.controller.js';
import { SandboxesModule } from './sandboxes/sandboxes.module.js';
import { StreamsModule } from './streams/streams.module.js';
import { TurnsModule } from './turns/turns.module.js';

@Module({
  imports: [
    DatabaseModule,
    StreamsModule,
    HarnessModule,
    ChatsModule,
    SandboxesModule,
    TurnsModule,
  ],
  controllers: [HealthController],
  providers: [],
})
export class AppModule {}
