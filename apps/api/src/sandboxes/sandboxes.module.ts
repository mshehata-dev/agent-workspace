import { Global, Module } from '@nestjs/common';
import { ChatsModule } from '../chats/chats.module.js';
import { PreviewProxyService } from './preview-proxy.service.js';
import { SandboxManager } from './sandbox-manager.service.js';
import { SandboxesController } from './sandboxes.controller.js';

@Global()
@Module({
  imports: [ChatsModule],
  controllers: [SandboxesController],
  providers: [SandboxManager, PreviewProxyService],
  exports: [SandboxManager, PreviewProxyService],
})
export class SandboxesModule {}
