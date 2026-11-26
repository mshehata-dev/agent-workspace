import { Injectable } from '@nestjs/common';
import type { ChatCleanupHook } from './chats.types.js';

interface RegisteredHook {
  order: number;
  handler: (chatId: string) => Promise<void>;
}

/**
 * Ordered lifecycle hook registry owned by ChatsModule so downstream runtime
 * modules (Turns, Sandboxes) can fence active work before cascade deletion
 * without creating circular NestJS module imports.
 */
@Injectable()
export class ChatLifecycleService implements ChatCleanupHook {
  private readonly hooks: RegisteredHook[] = [];

  registerBeforeChatDelete(
    order: number,
    handler: (chatId: string) => Promise<void>,
  ): void {
    this.hooks.push({ order, handler });
    this.hooks.sort((a, b) => a.order - b.order);
  }

  async beforeChatDelete(chatId: string): Promise<void> {
    for (const hook of this.hooks) {
      await hook.handler(chatId);
    }
  }
}
