import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import {
  type ChatDetailDto,
  type ChatSummaryDto,
  type CreateChatInput,
  CreateChatSchema,
  type UpdateChatInput,
  UpdateChatSchema,
} from '@agent-workspace/shared';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { ChatsService } from './chats.service.js';

@Controller('chats')
export class ChatsController {
  constructor(@Inject(ChatsService) private readonly chatsService: ChatsService) {}

  @Get()
  listChats(): Promise<ChatSummaryDto[]> {
    return this.chatsService.listChats();
  }

  @Post()
  createChat(
    @Body(new ZodValidationPipe(CreateChatSchema)) body: CreateChatInput,
  ): Promise<ChatSummaryDto> {
    return this.chatsService.createChat(body);
  }

  @Get(':chatId')
  getChat(@Param('chatId', ParseUUIDPipe) chatId: string): Promise<ChatDetailDto> {
    return this.chatsService.getChatDetail(chatId);
  }

  @Patch(':chatId')
  updateChat(
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Body(new ZodValidationPipe(UpdateChatSchema)) body: UpdateChatInput,
  ): Promise<ChatSummaryDto> {
    return this.chatsService.updateChat(chatId, body);
  }

  @Delete(':chatId')
  deleteChat(
    @Param('chatId', ParseUUIDPipe) chatId: string,
  ): Promise<{ deleted: true; id: string }> {
    return this.chatsService.deleteChat(chatId);
  }
}
