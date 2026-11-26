import { Module } from '@nestjs/common';
import { ChatsModule } from './chats/chats.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthController } from './health/health.controller.js';

@Module({
  imports: [DatabaseModule, ChatsModule],
  controllers: [HealthController],
  providers: [],
})
export class AppModule {}
