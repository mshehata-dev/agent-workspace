import {
  All,
  BadRequestException,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type {
  PreviewStatusDto,
  SandboxDto,
  WorkspaceFileContentDto,
  WorkspaceFileNode,
} from '@agent-workspace/shared';
import type { Request, Response } from 'express';
import { ChatsService } from '../chats/chats.service.js';
import { PreviewProxyService } from './preview-proxy.service.js';
import { SandboxManager } from './sandbox-manager.service.js';

@Controller('chats')
export class SandboxesController {
  constructor(
    @Inject(ChatsService) private readonly chatsService: ChatsService,
    @Inject(SandboxManager) private readonly sandboxManager: SandboxManager,
    @Inject(PreviewProxyService) private readonly previewProxy: PreviewProxyService,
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

  @Get(':chatId/preview-status')
  async getPreviewStatus(
    @Param('chatId', ParseUUIDPipe) chatId: string,
  ): Promise<PreviewStatusDto> {
    await this.chatsService.findChatOrThrow(chatId);
    return this.sandboxManager.getPreviewStatus(chatId);
  }

  @All(':chatId/preview')
  async proxyPreviewRoot(
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    await this.chatsService.findChatOrThrow(chatId);
    await this.previewProxy.handleHttpPreview(req, res, chatId);
  }

  @All(':chatId/preview/*splat')
  async proxyPreviewSubpath(
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    await this.chatsService.findChatOrThrow(chatId);
    await this.previewProxy.handleHttpPreview(req, res, chatId);
  }
}

@Controller('sandboxes')
export class SandboxPoolController {
  constructor(
    @Inject(SandboxManager) private readonly sandboxManager: SandboxManager,
  ) {}

  @Get('pool')
  getPoolStatus() {
    return this.sandboxManager.getPoolMetrics();
  }
}
