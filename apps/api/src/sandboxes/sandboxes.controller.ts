import {
  BadRequestException,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import type {
  SandboxDto,
  WorkspaceFileContentDto,
  WorkspaceFileNode,
} from '@agent-workspace/shared';
import { ChatsService } from '../chats/chats.service.js';
import { SandboxManager } from './sandbox-manager.service.js';

@Controller('chats')
export class SandboxesController {
  constructor(
    @Inject(ChatsService) private readonly chatsService: ChatsService,
    @Inject(SandboxManager) private readonly sandboxManager: SandboxManager,
  ) {}

  @Get(':chatId/sandbox')
  async getSandbox(
    @Param('chatId', ParseUUIDPipe) chatId: string,
  ): Promise<{ sandbox: SandboxDto | null }> {
    await this.chatsService.findChatOrThrow(chatId);
    const sandbox = await this.sandboxManager.getStatus(chatId);
    return { sandbox };
  }

  @Post(':chatId/sandbox/reset')
  async resetSandbox(
    @Param('chatId', ParseUUIDPipe) chatId: string,
  ): Promise<{ sandbox: SandboxDto }> {
    await this.chatsService.findChatOrThrow(chatId);
    const sandbox = await this.sandboxManager.resetSandbox(chatId);
    return { sandbox };
  }

  @Get(':chatId/files')
  async listWorkspaceFiles(
    @Param('chatId', ParseUUIDPipe) chatId: string,
  ): Promise<{ files: WorkspaceFileNode[] }> {
    await this.chatsService.findChatOrThrow(chatId);
    const files = await this.sandboxManager.listFiles(chatId);
    return { files };
  }

  @Get(':chatId/files/content')
  async readWorkspaceFile(
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Query('path') path?: string,
  ): Promise<WorkspaceFileContentDto> {
    await this.chatsService.findChatOrThrow(chatId);
    if (!path || path.trim().length === 0) {
      throw new BadRequestException('Query parameter "path" is required');
    }
    return this.sandboxManager.readFile(chatId, path);
  }
}
