import { Module } from '@nestjs/common';
import { ChatLifecycleService } from './chat-lifecycle.service.js';
import { ChatsController } from './chats.controller.js';
import { ChatsService } from './chats.service.js';

@Module({
  controllers: [ChatsController],
  providers: [ChatLifecycleService, ChatsService],
  exports: [ChatLifecycleService, ChatsService],
})
export class ChatsModule {}
