import { Module } from '@nestjs/common';
import { ChatsModule } from '../chats/chats.module.js';
import { HarnessModule } from '../harness/harness.module.js';
import { SandboxesModule } from '../sandboxes/sandboxes.module.js';
import { TurnsController } from './turns.controller.js';
import { TurnsService } from './turns.service.js';

@Module({
  imports: [ChatsModule, SandboxesModule, HarnessModule],
  controllers: [TurnsController],
  providers: [TurnsService],
  exports: [TurnsService],
})
export class TurnsModule {}
