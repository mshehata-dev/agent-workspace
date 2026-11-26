import { Global, Module } from '@nestjs/common';
import { ChatsModule } from '../chats/chats.module.js';
import { SandboxManager } from './sandbox-manager.service.js';
import { SandboxesController } from './sandboxes.controller.js';

@Global()
@Module({
  imports: [ChatsModule],
  controllers: [SandboxesController],
  providers: [SandboxManager],
  exports: [SandboxManager],
})
export class SandboxesModule {}
