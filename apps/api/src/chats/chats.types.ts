export const CHAT_CLEANUP_HOOK = Symbol('CHAT_CLEANUP_HOOK');

/**
 * Optional lifecycle hook invoked before deleting a chat row so runtime
 * managers (turns, sandboxes) can fence active work before cascade deletion.
 */
export interface ChatCleanupHook {
  beforeChatDelete(chatId: string): Promise<void>;
}
