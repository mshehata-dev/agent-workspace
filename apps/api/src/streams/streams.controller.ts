import { Controller, Get, Inject, Param, ParseUUIDPipe, Res } from '@nestjs/common';
import type { TurnStatus } from '@agent-workspace/shared';
import { desc, eq } from 'drizzle-orm';
import type { Response } from 'express';
import { ChatsService } from '../chats/chats.service.js';
import { DatabaseService } from '../database/database.service.js';
import { turns } from '../database/schema.js';
import { StreamsService } from './streams.service.js';

const STREAMABLE_TURN_STATUSES = new Set<TurnStatus>(['STARTING_SANDBOX', 'RUNNING']);

@Controller('chats')
export class StreamsController {
  constructor(
    @Inject(ChatsService) private readonly chatsService: ChatsService,
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(StreamsService) private readonly streamsService: StreamsService,
  ) {}

  /** Resumes the currently active SSE turn stream after a page refresh or reconnect. */
  @Get(':chatId/stream')
  async resumeActiveStream(
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Res() res: Response,
  ): Promise<void> {
    await this.chatsService.findChatOrThrow(chatId);

    const [latestTurn] = await this.database.db
      .select()
      .from(turns)
      .where(eq(turns.chatId, chatId))
      .orderBy(desc(turns.startedAt))
      .limit(1);

    if (
      !latestTurn ||
      !latestTurn.activeStreamId ||
      !STREAMABLE_TURN_STATUSES.has(latestTurn.status)
    ) {
      res.status(204).end();
      return;
    }

    const stream = await this.streamsService.resumeStream(latestTurn.activeStreamId);
    if (!stream) {
      res.status(204).end();
      return;
    }

    await this.streamsService.pipeToExpressResponse(stream, res);
  }
}
