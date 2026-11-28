import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import type { ChatSummaryDto, SandboxStatus } from '@agent-workspace/shared';
import { apiClient } from '@/lib/api';
import { queryKeys } from '@/lib/query-client';

const ACTIVE_CHAT_STORAGE_KEY = 'agent-workspace:active-chat-id';
const EMPTY_CHATS: ChatSummaryDto[] = [];

function readInitialChatId(): string | null {
  if (typeof window === 'undefined') return null;
  const fromQuery = new URLSearchParams(window.location.search).get('chat');
  if (fromQuery) return fromQuery;
  try {
    return window.localStorage.getItem(ACTIVE_CHAT_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function persistActiveChatId(chatId: string | null): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  try {
    if (chatId) {
      url.searchParams.set('chat', chatId);
      window.localStorage.setItem(ACTIVE_CHAT_STORAGE_KEY, chatId);
    } else {
      url.searchParams.delete('chat');
      window.localStorage.removeItem(ACTIVE_CHAT_STORAGE_KEY);
    }
  } catch {
    // Ignore storage write issues
  }
  window.history.replaceState({}, '', url.toString());
}

function isInProgressStatus(
  status: ChatSummaryDto['activeTurnStatus'],
): boolean {
  return status === 'STARTING_SANDBOX' || status === 'RUNNING';
}

export interface ChatsContextValue {
  chats: ChatSummaryDto[];
  chatsQuery: UseQueryResult<ChatSummaryDto[], Error>;
  activeChatId: string | null;
  validActiveChatId: string | null;
  unreadChatIds: ReadonlySet<string>;
  setActiveChatId: (chatId: string | null) => void;
  selectChat: (chatId: string) => void;
  markChatRead: (chatId: string) => void;
  notifyTurnStarted: (chatId: string) => void;
  notifyTurnFinished: (chatId: string) => Promise<void>;
  syncChatDetail: (detailChat: ChatSummaryDto) => void;
  syncChatSandboxStatus: (chatId: string, sandboxStatus: SandboxStatus | null) => void;
}

const ChatsContext = createContext<ChatsContextValue | null>(null);

export function ChatsProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [activeChatId, setActiveChatId] = useState<string | null>(() =>
    readInitialChatId(),
  );
  const [unreadChatIds, setUnreadChatIds] = useState<Set<string>>(() => new Set());

  const turnStartSyncTimerRef = useRef<number | null>(null);
  const prevTurnStatusRef = useRef<Map<string, ChatSummaryDto['activeTurnStatus']>>(
    new Map(),
  );

  useEffect(() => {
    return () => {
      if (turnStartSyncTimerRef.current !== null) {
        window.clearTimeout(turnStartSyncTimerRef.current);
      }
    };
  }, []);

  const chatsQuery = useQuery({
    queryKey: queryKeys.chats,
    queryFn: () => apiClient.listChats(),
    refetchInterval: (query) => {
      const list = query.state.data;
      if (!list) return false;
      const hasActiveChat = list.some(
        (c) =>
          c.activeTurnStatus === 'STARTING_SANDBOX' ||
          c.activeTurnStatus === 'RUNNING' ||
          c.activeTurnStatus === 'WAITING_FOR_USER' ||
          c.sandboxStatus === 'creating' ||
          c.sandboxStatus === 'warm' ||
          c.sandboxStatus === 'stopping',
      );
      return hasActiveChat ? 2_500 : false;
    },
  });

  const chats = chatsQuery.data ?? EMPTY_CHATS;
  const validActiveChatId = useMemo(() => {
    if (activeChatId && chats.some((c) => c.id === activeChatId)) {
      return activeChatId;
    }
    return chats[0]?.id ?? null;
  }, [activeChatId, chats]);

  // Keep persisted active chat ID synchronized with validated selection.
  useEffect(() => {
    if (chatsQuery.isSuccess && validActiveChatId !== activeChatId) {
      setActiveChatId(validActiveChatId);
      persistActiveChatId(validActiveChatId);
    }
  }, [activeChatId, chatsQuery.isSuccess, validActiveChatId]);

  // Mark inactive chats as unread when a background turn finishes, and clear when viewed.
  useEffect(() => {
    const prevMap = prevTurnStatusRef.current;
    const nextMap = new Map<string, ChatSummaryDto['activeTurnStatus']>();
    const newlyUnread: string[] = [];

    for (const chat of chats) {
      const prevStatus = prevMap.get(chat.id);
      if (
        isInProgressStatus(prevStatus ?? null) &&
        !isInProgressStatus(chat.activeTurnStatus) &&
        chat.id !== validActiveChatId
      ) {
        newlyUnread.push(chat.id);
      }
      nextMap.set(chat.id, chat.activeTurnStatus);
    }
    prevTurnStatusRef.current = nextMap;

    setUnreadChatIds((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const id of newlyUnread) {
        if (!next.has(id)) {
          next.add(id);
          changed = true;
        }
      }
      if (validActiveChatId && next.has(validActiveChatId)) {
        next.delete(validActiveChatId);
        changed = true;
      }
      // Prune deleted chats
      const existingIds = new Set(chats.map((c) => c.id));
      for (const id of next) {
        if (!existingIds.has(id)) {
          next.delete(id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [chats, validActiveChatId]);

  const markChatRead = useCallback((chatId: string) => {
    setUnreadChatIds((prev) => {
      if (!prev.has(chatId)) return prev;
      const next = new Set(prev);
      next.delete(chatId);
      return next;
    });
  }, []);

  const selectChat = useCallback(
    (chatId: string) => {
      setActiveChatId(chatId);
      persistActiveChatId(chatId);
      markChatRead(chatId);
      void queryClient.invalidateQueries({ queryKey: queryKeys.chats });
      void queryClient.invalidateQueries({ queryKey: queryKeys.chatDetail(chatId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.sandbox(chatId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.previewStatus(chatId) });
    },
    [markChatRead, queryClient],
  );

  const notifyTurnStarted = useCallback(
    (chatId: string) => {
      markChatRead(chatId);
      queryClient.setQueryData<ChatSummaryDto[]>(queryKeys.chats, (prev) => {
        if (!prev) return prev;
        let changed = false;
        const next = prev.map((c) => {
          if (c.id === chatId && !isInProgressStatus(c.activeTurnStatus)) {
            changed = true;
            return { ...c, activeTurnStatus: 'STARTING_SANDBOX' as const };
          }
          return c;
        });
        return changed ? next : prev;
      });

      if (turnStartSyncTimerRef.current !== null) {
        window.clearTimeout(turnStartSyncTimerRef.current);
      }
      turnStartSyncTimerRef.current = window.setTimeout(() => {
        turnStartSyncTimerRef.current = null;
        void queryClient.invalidateQueries({ queryKey: queryKeys.chats });
        void queryClient.invalidateQueries({
          queryKey: queryKeys.chatDetail(chatId),
        });
      }, 400);
    },
    [markChatRead, queryClient],
  );

  const notifyTurnFinished = useCallback(
    async (chatId: string) => {
      if (turnStartSyncTimerRef.current !== null) {
        window.clearTimeout(turnStartSyncTimerRef.current);
        turnStartSyncTimerRef.current = null;
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.chats }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.chatDetail(chatId),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.sandbox(chatId),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.workspaceFiles(chatId),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.previewStatus(chatId),
        }),
      ]);
    },
    [queryClient],
  );

  const syncChatDetail = useCallback(
    (detailChat: ChatSummaryDto) => {
      queryClient.setQueryData<ChatSummaryDto[]>(queryKeys.chats, (prev) => {
        if (!prev) return prev;
        let changed = false;
        const next = prev.map((c) => {
          if (
            c.id === detailChat.id &&
            (c.activeTurnStatus !== detailChat.activeTurnStatus ||
              c.activeTurnId !== detailChat.activeTurnId ||
              c.sandboxStatus !== detailChat.sandboxStatus ||
              c.title !== detailChat.title ||
              c.totalCostUsd !== detailChat.totalCostUsd)
          ) {
            changed = true;
            return detailChat;
          }
          return c;
        });
        return changed ? next : prev;
      });
    },
    [queryClient],
  );

  const syncChatSandboxStatus = useCallback(
    (chatId: string, sandboxStatus: SandboxStatus | null) => {
      queryClient.setQueryData<ChatSummaryDto[]>(queryKeys.chats, (prev) => {
        if (!prev) return prev;
        let changed = false;
        const updated = prev.map((c) => {
          if (c.id === chatId && c.sandboxStatus !== sandboxStatus) {
            changed = true;
            return { ...c, sandboxStatus };
          }
          return c;
        });
        return changed ? updated : prev;
      });
    },
    [queryClient],
  );

  const value = useMemo<ChatsContextValue>(
    () => ({
      chats,
      chatsQuery,
      activeChatId,
      validActiveChatId,
      unreadChatIds,
      setActiveChatId,
      selectChat,
      markChatRead,
      notifyTurnStarted,
      notifyTurnFinished,
      syncChatDetail,
      syncChatSandboxStatus,
    }),
    [
      activeChatId,
      chats,
      chatsQuery,
      markChatRead,
      notifyTurnFinished,
      notifyTurnStarted,
      selectChat,
      syncChatDetail,
      syncChatSandboxStatus,
      unreadChatIds,
      validActiveChatId,
    ],
  );

  return (
    <ChatsContext.Provider value={value}>{children}</ChatsContext.Provider>
  );
}

export function useChats(): ChatsContextValue {
  const ctx = useContext(ChatsContext);
  if (!ctx) {
    throw new Error('useChats must be used within a ChatsProvider');
  }
  return ctx;
}

export function useOptionalChats(): ChatsContextValue | null {
  return useContext(ChatsContext);
}
