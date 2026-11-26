import {
  Body,
  Controller,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
} from '@nestjs/common';
import {
  type AnswerQuestionInput,
  AnswerQuestionSchema,
} from '@agent-workspace/shared';
import type { Response } from 'express';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import {
  SendMessagesRequestSchema,
  type SendMessagesRequest,
} from './turn-utils.js';
import { TurnsService } from './turns.service.js';

@Controller('chats')
export class TurnsController {
  constructor(@Inject(TurnsService) private readonly turnsService: TurnsService) {}

  @Post(':chatId/messages')
  async postMessages(
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Body(new ZodValidationPipe(SendMessagesRequestSchema))
    body: SendMessagesRequest,
    @Res() res: Response,
  ): Promise<void> {
    await this.turnsService.handleMessagesRequest(chatId, body, res);
  }

  @Post(':chatId/stop')
  stopTurn(
    @Param('chatId', ParseUUIDPipe) chatId: string,
  ): Promise<{ stopped: boolean; turnId: string | null }> {
    return this.turnsService.stopActiveTurn(chatId);
  }

  @Post(':chatId/answer')
  async answerQuestion(
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Body(new ZodValidationPipe(AnswerQuestionSchema))
    body: AnswerQuestionInput,
    @Res() res: Response,
  ): Promise<void> {
    await this.turnsService.handleAnswerRequest(chatId, body, res);
  }
}
