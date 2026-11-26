import { QueryClient } from '@tanstack/react-query';
import { ApiError } from './api';

export const MAX_TRANSIENT_RETRIES = 5;
export const TRANSIENT_RETRY_DELAY_MS = 1_000;

const TRANSIENT_HTTP_STATUSES = new Set([408, 429, 502, 503, 504]);

export const queryKeys = {
  harnesses: ['harnesses'] as const,
  chats: ['chats'] as const,
  chatDetail: (chatId: string) => ['chats', chatId] as const,
  sandbox: (chatId: string) => ['chats', chatId, 'sandbox'] as const,
  previewStatus: (chatId: string) => ['chats', chatId, 'preview-status'] as const,
  workspaceFiles: (chatId: string) => ['chats', chatId, 'files'] as const,
  workspaceFile: (chatId: string, filePath: string) =>
    ['chats', chatId, 'files', filePath] as const,
};

/**
 * Retries transient backend startup/proxy/network failures (up to 5 times,
 * spaced 1s apart) while failing immediately on client/domain errors (4xx).
 */
export function shouldRetryApiError(failureCount: number, error: unknown): boolean {
  if (failureCount >= MAX_TRANSIENT_RETRIES) {
    return false;
  }

  if (error instanceof ApiError) {
    return TRANSIENT_HTTP_STATUSES.has(error.status);
  }

  return true;
}

/** Creates the configured React Query client for Workspace REST state and polling. */
export function createAppQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: shouldRetryApiError,
        retryDelay: () => TRANSIENT_RETRY_DELAY_MS,
        refetchOnWindowFocus: false,
        staleTime: 2_000,
      },
      mutations: {
        retry: 0,
      },
    },
  });
}
