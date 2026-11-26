import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  DEFAULT_HARNESS,
  DEFAULT_MODEL,
  HARNESS_CATALOG,
  type ChatDetailDto,
  type ChatSummaryDto,
  type HarnessId,
  type SandboxDto,
  type WorkspaceFileNode,
} from '@agent-workspace/shared';
import type { UIMessage } from 'ai';
import {
  Check,
  KeyRound,
  Monitor,
  Moon,
  PanelLeft,
  PanelRight,
  Plus,
  Sparkles,
  Sun,
} from 'lucide-react';
import { ChatPane } from '@/components/ChatPane';
import { ChatSidebar } from '@/components/ChatSidebar';
import { WorkspacePanel } from '@/components/WorkspacePanel';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { ApiError, apiClient } from '@/lib/api';
import { formatCostUsd, sanitizeUserError } from '@/lib/humanize';
import { createAppQueryClient, queryKeys } from '@/lib/query-client';
import { useTheme, type ThemePreference } from '@/lib/theme';
import { cn } from '@/lib/utils';
import {
  hasWebProjectFiles,
  resolveWorkspacePreviewMode,
} from '@/lib/workspace-preview';

const ACTIVE_CHAT_STORAGE_KEY = 'agent-workspace:active-chat-id';
const SIDEBAR_WIDTH_STORAGE_KEY = 'agent-workspace:sidebar-width';
const WORKSPACE_WIDTH_STORAGE_KEY = 'agent-workspace:workspace-width';

const DEFAULT_SIDEBAR_WIDTH = 264;
const MIN_SIDEBAR_WIDTH = 220;
const MAX_SIDEBAR_WIDTH = 380;

const MIN_WORKSPACE_WIDTH = 340;
const MAX_WORKSPACE_WIDTH = 820;
const KEYBOARD_RESIZE_STEP = 16;

function readInitialWidth(
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
    if (Number.isFinite(parsed)) {
      return Math.min(max, Math.max(min, parsed));
    }
  } catch {
    // Ignore storage read issues
  }
  return Math.min(max, Math.max(min, fallback));
}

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

function persistActiveChatId(chatId: string | null): void {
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

function isSameSandboxState(a: SandboxDto | null, b: SandboxDto | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.status === b.status &&
    a.previewPort === b.previewPort &&
    a.containerId === b.containerId &&
    a.errorMessage === b.errorMessage
  );
}

const EMPTY_CHATS: ChatSummaryDto[] = [];
const EMPTY_FILES: WorkspaceFileNode[] = [];

export interface AppProps {
  queryClient?: QueryClient;
}

export function App({ queryClient }: AppProps = {}) {
  const [client] = useState(() => queryClient ?? createAppQueryClient());
  return (
    <QueryClientProvider client={client}>
      <AppWorkspace />
    </QueryClientProvider>
  );
}

function AppWorkspace() {
  const queryClient = useQueryClient();
  const { preference, resolvedTheme, setPreference } = useTheme();

  const [activeChatId, setActiveChatId] = useState<string | null>(() =>
    readInitialChatId(),
  );
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [dismissedQueryError, setDismissedQueryError] = useState(false);

  const [showSidebar, setShowSidebar] = useState(true);
  const [showWorkspace, setShowWorkspace] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(() =>
    readInitialWidth(
      SIDEBAR_WIDTH_STORAGE_KEY,
      DEFAULT_SIDEBAR_WIDTH,
      MIN_SIDEBAR_WIDTH,
      MAX_SIDEBAR_WIDTH,
    ),
  );
  const [workspaceWidth, setWorkspaceWidth] = useState(() => {
    const defaultWidth =
      typeof window !== 'undefined'
        ? Math.round(window.innerWidth * 0.42)
        : 520;
    return readInitialWidth(
      WORKSPACE_WIDTH_STORAGE_KEY,
      defaultWidth,
      MIN_WORKSPACE_WIDTH,
      MAX_WORKSPACE_WIDTH,
    );
  });
  const [activeDrag, setActiveDrag] = useState<'sidebar' | 'workspace' | null>(
    null,
  );
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1440,
  );

  const filesRefreshTimerRef = useRef<number | null>(null);
  const dragStateRef = useRef<{
    pane: 'sidebar' | 'workspace';
    startX: number;
    startWidth: number;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (filesRefreshTimerRef.current !== null) {
        window.clearTimeout(filesRefreshTimerRef.current);
      }
    };
  }, []);

  // Track viewport width + keyboard shortcuts for layout toggling (Cmd/Ctrl+B and Cmd/Ctrl+\).
  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      if (event.key.toLowerCase() === 'b') {
        event.preventDefault();
        setShowSidebar((v) => !v);
      } else if (event.key === '\\') {
        event.preventDefault();
        setShowWorkspace((v) => !v);
      }
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  // Split-pane drag handlers.
  useEffect(() => {
    if (!activeDrag) return;

    const handlePointerMove = (event: PointerEvent) => {
      const drag = dragStateRef.current;
      if (!drag) return;
      const deltaX = event.clientX - drag.startX;
      if (drag.pane === 'sidebar') {
        const next = Math.min(
          MAX_SIDEBAR_WIDTH,
          Math.max(MIN_SIDEBAR_WIDTH, drag.startWidth + deltaX),
        );
        setSidebarWidth(next);
      } else {
        const maxAllowed = Math.min(
          MAX_WORKSPACE_WIDTH,
          Math.max(MIN_WORKSPACE_WIDTH, window.innerWidth - 360),
        );
        const next = Math.min(
          maxAllowed,
          Math.max(MIN_WORKSPACE_WIDTH, drag.startWidth - deltaX),
        );
        setWorkspaceWidth(next);
      }
    };

    const handlePointerUp = () => {
      const drag = dragStateRef.current;
      dragStateRef.current = null;
      setActiveDrag(null);
      try {
        if (drag?.pane === 'sidebar') {
          window.localStorage.setItem(
            SIDEBAR_WIDTH_STORAGE_KEY,
            String(sidebarWidth),
          );
        } else if (drag?.pane === 'workspace') {
          window.localStorage.setItem(
            WORKSPACE_WIDTH_STORAGE_KEY,
            String(workspaceWidth),
          );
        }
      } catch {
        // Ignore storage write issues
      }
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [activeDrag, sidebarWidth, workspaceWidth]);

  const startResize = (
    pane: 'sidebar' | 'workspace',
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    event.preventDefault();
    dragStateRef.current = {
      pane,
      startX: event.clientX,
      startWidth: pane === 'sidebar' ? sidebarWidth : workspaceWidth,
    };
    setActiveDrag(pane);
  };

  const handleSplitterKeyDown = (
    pane: 'sidebar' | 'workspace',
    event: ReactKeyboardEvent<HTMLDivElement>,
  ) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const sign = event.key === 'ArrowRight' ? 1 : -1;
    if (pane === 'sidebar') {
      const next = Math.min(
        MAX_SIDEBAR_WIDTH,
        Math.max(MIN_SIDEBAR_WIDTH, sidebarWidth + sign * KEYBOARD_RESIZE_STEP),
      );
      setSidebarWidth(next);
      try {
        window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage write issues
      }
    } else {
      const maxAllowed = Math.min(
        MAX_WORKSPACE_WIDTH,
        Math.max(MIN_WORKSPACE_WIDTH, viewportWidth - 360),
      );
      const next = Math.min(
        maxAllowed,
        Math.max(MIN_WORKSPACE_WIDTH, workspaceWidth - sign * KEYBOARD_RESIZE_STEP),
      );
      setWorkspaceWidth(next);
      try {
        window.localStorage.setItem(WORKSPACE_WIDTH_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage write issues
      }
    }
  };

  const resetPaneWidth = (pane: 'sidebar' | 'workspace') => {
    if (pane === 'sidebar') {
      setSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
      try {
        window.localStorage.setItem(
          SIDEBAR_WIDTH_STORAGE_KEY,
          String(DEFAULT_SIDEBAR_WIDTH),
        );
      } catch {
        // Ignore storage write issues
      }
    } else {
      const resetWidth = Math.min(
        MAX_WORKSPACE_WIDTH,
        Math.max(MIN_WORKSPACE_WIDTH, Math.round(window.innerWidth * 0.42)),
      );
      setWorkspaceWidth(resetWidth);
      try {
        window.localStorage.setItem(
          WORKSPACE_WIDTH_STORAGE_KEY,
          String(resetWidth),
        );
      } catch {
        // Ignore storage write issues
      }
    }
  };

  const harnessesQuery = useQuery({
    queryKey: queryKeys.harnesses,
    queryFn: () => apiClient.getHarnesses(),
    staleTime: 60_000,
  });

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

  const harnessesInfo = harnessesQuery.data ?? null;
  const chats = chatsQuery.data ?? EMPTY_CHATS;
  const validActiveChatId =
    activeChatId && chats.some((c) => c.id === activeChatId)
      ? activeChatId
      : (chats[0]?.id ?? null);

  // Keep activeChatId aligned with fetched chats once the conversation list loads.
  useEffect(() => {
    if (!chatsQuery.data) return;
    if (validActiveChatId === activeChatId) return;
    setActiveChatId(validActiveChatId);
    persistActiveChatId(validActiveChatId);
    setSelectedFilePath(null);
  }, [activeChatId, chatsQuery.data, validActiveChatId]);

  const chatDetailQuery = useQuery({
    queryKey: queryKeys.chatDetail(validActiveChatId ?? '__none__'),
    queryFn: () => apiClient.getChatDetail(validActiveChatId!),
    enabled: validActiveChatId !== null,
  });

  const chatDetail = chatDetailQuery.data ?? null;

  // Keep sidebar summary aligned with freshly loaded chatDetail (e.g. turn finished while unfocused).
  useEffect(() => {
    const detailChat = chatDetailQuery.data?.chat;
    if (!detailChat) return;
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
  }, [chatDetailQuery.data?.chat, queryClient]);

  const sandboxQuery = useQuery({
    queryKey: queryKeys.sandbox(validActiveChatId ?? '__none__'),
    queryFn: () => apiClient.getSandboxStatus(validActiveChatId!),
    enabled: validActiveChatId !== null && chatDetail !== null,
    retry: 1,
    refetchInterval: (query) => {
      const currentSandbox = query.state.data ?? chatDetail?.sandbox ?? null;
      const turnStatus = chatDetail?.activeTurn?.status;
      const isTurnActive =
        turnStatus === 'STARTING_SANDBOX' || turnStatus === 'RUNNING';
      const isSandboxTransitioning =
        currentSandbox?.status === 'creating' ||
        currentSandbox?.status === 'warm' ||
        currentSandbox?.status === 'stopping';
      return isTurnActive || isSandboxTransitioning ? 2_500 : false;
    },
  });

  const sandbox = sandboxQuery.data ?? chatDetail?.sandbox ?? null;

  const filesQuery = useQuery({
    queryKey: queryKeys.workspaceFiles(validActiveChatId ?? '__none__'),
    queryFn: () => apiClient.listWorkspaceFiles(validActiveChatId!),
    enabled: validActiveChatId !== null && sandbox?.status === 'ready',
  });

  const files =
    validActiveChatId !== null && sandbox?.status === 'ready'
      ? (filesQuery.data ?? EMPTY_FILES)
      : EMPTY_FILES;

  const isActiveTurn =
    chatDetail?.activeTurn?.status === 'RUNNING' ||
    chatDetail?.activeTurn?.status === 'STARTING_SANDBOX';

  const previewStatusQuery = useQuery({
    queryKey: queryKeys.previewStatus(validActiveChatId ?? '__none__'),
    queryFn: () => apiClient.getPreviewStatus(validActiveChatId!),
    enabled:
      validActiveChatId !== null &&
      sandbox?.status === 'ready' &&
      files.length > 0,
    retry: 1,
    refetchInterval: (query) => {
      if (!validActiveChatId || sandbox?.status !== 'ready' || files.length === 0) {
        return false;
      }
      const mode = query.state.data?.mode;
      if (isActiveTurn) return 2_500;
      return mode === 'none' && hasWebProjectFiles(files) ? 3_000 : false;
    },
  });

  const previewStatus =
    validActiveChatId !== null &&
    sandbox?.status === 'ready' &&
    files.length > 0
      ? (previewStatusQuery.data ?? null)
      : null;

  const resolvedPreviewMode = resolveWorkspacePreviewMode({
    sandboxReady: sandbox?.status === 'ready',
    isTurnActive: isActiveTurn,
    files,
    previewStatus,
  });

  const previewDocPath =
    resolvedPreviewMode.kind === 'document'
      ? resolvedPreviewMode.file.path
      : null;

  const previewDocQuery = useQuery({
    queryKey: queryKeys.workspaceFile(
      validActiveChatId ?? '__none__',
      previewDocPath ?? '__none__',
    ),
    queryFn: () =>
      apiClient.readWorkspaceFile(validActiveChatId!, previewDocPath!),
    enabled: validActiveChatId !== null && previewDocPath !== null,
  });

  const fileContentQuery = useQuery({
    queryKey: queryKeys.workspaceFile(
      validActiveChatId ?? '__none__',
      selectedFilePath ?? '__none__',
    ),
    queryFn: () =>
      apiClient.readWorkspaceFile(validActiveChatId!, selectedFilePath!),
    enabled: validActiveChatId !== null && selectedFilePath !== null,
  });

  const syncSandboxMeta = useCallback(
    (chatId: string, next: SandboxDto | null) => {
      queryClient.setQueryData<ChatDetailDto | undefined>(
        queryKeys.chatDetail(chatId),
        (prev) =>
          prev && !isSameSandboxState(prev.sandbox, next)
            ? { ...prev, sandbox: next }
            : prev,
      );
      const nextStatus = next?.status ?? null;
      queryClient.setQueryData<ChatSummaryDto[]>(queryKeys.chats, (prev) => {
        if (!prev) return prev;
        let changed = false;
        const updated = prev.map((c) => {
          if (c.id === chatId && c.sandboxStatus !== nextStatus) {
            changed = true;
            return { ...c, sandboxStatus: nextStatus };
          }
          return c;
        });
        return changed ? updated : prev;
      });
    },
    [queryClient],
  );

  // Sync polled sandbox status into the conversation list badge and chat detail cache.
  useEffect(() => {
    if (!validActiveChatId || sandboxQuery.data === undefined) return;
    syncSandboxMeta(validActiveChatId, sandboxQuery.data);
  }, [sandboxQuery.data, syncSandboxMeta, validActiveChatId]);

  useEffect(() => {
    return () => {
      if (filesRefreshTimerRef.current !== null) {
        window.clearTimeout(filesRefreshTimerRef.current);
      }
    };
  }, []);

  const createChatMutation = useMutation({
    mutationFn: () =>
      apiClient.createChat({
        defaultHarness: DEFAULT_HARNESS,
        defaultModel: DEFAULT_MODEL,
      }),
    onSuccess: (created) => {
      setDismissedQueryError(false);
      setActionError(null);
      queryClient.setQueryData<ChatSummaryDto[]>(queryKeys.chats, (prev) =>
        prev ? [created, ...prev.filter((c) => c.id !== created.id)] : [created],
      );
      queryClient.setQueryData<ChatDetailDto>(queryKeys.chatDetail(created.id), {
        chat: created,
        sandbox: null,
        activeTurn: null,
        messages: [],
      });
      queryClient.setQueryData<SandboxDto | null>(queryKeys.sandbox(created.id), null);
      setActiveChatId(created.id);
      persistActiveChatId(created.id);
      setSelectedFilePath(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.chats });
      void queryClient.invalidateQueries({ queryKey: queryKeys.chatDetail(created.id) });
    },
    onError: (err) => {
      setActionError(
        err instanceof Error ? err.message : 'Failed to create conversation',
      );
    },
  });

  const renameChatMutation = useMutation({
    mutationFn: ({ chatId, title }: { chatId: string; title: string }) =>
      apiClient.updateChat(chatId, { title }),
    onSuccess: (updated, { chatId }) => {
      queryClient.setQueryData<ChatSummaryDto[]>(queryKeys.chats, (prev) =>
        prev ? prev.map((c) => (c.id === chatId ? updated : c)) : prev,
      );
      queryClient.setQueryData<ChatDetailDto | undefined>(
        queryKeys.chatDetail(chatId),
        (prev) => (prev ? { ...prev, chat: updated } : prev),
      );
    },
  });

  const deleteChatMutation = useMutation({
    mutationFn: async (chatId: string) => {
      try {
        await apiClient.deleteChat(chatId);
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 404)) {
          throw err;
        }
      }
      return chatId;
    },
    onSuccess: (chatId) => {
      setActionError(null);
      let nextChats: ChatSummaryDto[] = [];
      queryClient.setQueryData<ChatSummaryDto[]>(queryKeys.chats, (prev) => {
        nextChats = (prev ?? []).filter((c) => c.id !== chatId);
        return nextChats;
      });
      queryClient.removeQueries({ queryKey: queryKeys.chatDetail(chatId) });
      queryClient.removeQueries({ queryKey: queryKeys.sandbox(chatId) });
      queryClient.removeQueries({ queryKey: queryKeys.workspaceFiles(chatId) });

      if (activeChatId === chatId) {
        const nextId = nextChats[0]?.id ?? null;
        setActiveChatId(nextId);
        persistActiveChatId(nextId);
        setSelectedFilePath(null);
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.chats });
    },
    onError: (err) => {
      setActionError(
        err instanceof Error ? err.message : 'Failed to delete conversation',
      );
    },
  });

  const updateHarnessSettingsMutation = useMutation({
    mutationFn: ({
      chatId,
      harness,
      model,
    }: {
      chatId: string;
      harness: HarnessId;
      model: string;
    }) =>
      apiClient.updateChat(chatId, {
        defaultHarness: harness,
        defaultModel: model,
      }),
    onMutate: ({ chatId, harness, model }) => {
      queryClient.setQueryData<ChatSummaryDto[]>(queryKeys.chats, (prev) =>
        prev
          ? prev.map((c) =>
              c.id === chatId
                ? { ...c, defaultHarness: harness, defaultModel: model }
                : c,
            )
          : prev,
      );
      queryClient.setQueryData<ChatDetailDto | undefined>(
        queryKeys.chatDetail(chatId),
        (prev) =>
          prev
            ? {
                ...prev,
                chat: {
                  ...prev.chat,
                  defaultHarness: harness,
                  defaultModel: model,
                },
              }
            : prev,
      );
    },
    onSuccess: (updated, { chatId }) => {
      queryClient.setQueryData<ChatSummaryDto[]>(queryKeys.chats, (prev) =>
        prev ? prev.map((c) => (c.id === chatId ? updated : c)) : prev,
      );
      queryClient.setQueryData<ChatDetailDto | undefined>(
        queryKeys.chatDetail(chatId),
        (prev) => (prev ? { ...prev, chat: updated } : prev),
      );
    },
  });

  const verifySandboxMutation = useMutation({
    mutationFn: (chatId: string) => apiClient.getSandboxStatus(chatId),
    onSuccess: (next, chatId) => {
      queryClient.setQueryData<SandboxDto | null>(queryKeys.sandbox(chatId), next);
      syncSandboxMeta(chatId, next);
      if (next?.status === 'ready') {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.workspaceFiles(chatId),
        });
        void queryClient.invalidateQueries({
          queryKey: queryKeys.previewStatus(chatId),
        });
      }
    },
    onError: (err) => {
      setActionError(
        err instanceof Error ? err.message : 'Failed to inspect project workspace',
      );
    },
  });

  const resetSandboxMutation = useMutation({
    mutationFn: (chatId: string) => apiClient.resetSandbox(chatId),
    onSuccess: (next, chatId) => {
      queryClient.setQueryData<SandboxDto | null>(queryKeys.sandbox(chatId), next);
      syncSandboxMeta(chatId, next);
      setSelectedFilePath(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.chats });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.workspaceFiles(chatId),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.previewStatus(chatId),
      });
    },
    onError: (err) => {
      setActionError(
        err instanceof Error ? err.message : 'Failed to restart project workspace',
      );
    },
  });

  const handleSelectChat = useCallback(
    (chatId: string) => {
      const switched = chatId !== activeChatId || chatDetail?.chat.id !== chatId;
      setActionError(null);
      setDismissedQueryError(false);
      setActiveChatId(chatId);
      persistActiveChatId(chatId);
      if (switched) {
        setSelectedFilePath(null);
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.chats });
      void queryClient.invalidateQueries({ queryKey: queryKeys.chatDetail(chatId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.sandbox(chatId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.previewStatus(chatId) });
    },
    [activeChatId, chatDetail?.chat.id, queryClient],
  );

  const handleCreateChat = useCallback(async () => {
    await createChatMutation.mutateAsync().catch(() => undefined);
  }, [createChatMutation]);

  const handleRenameChat = useCallback(
    async (chatId: string, title: string) => {
      await renameChatMutation.mutateAsync({ chatId, title });
    },
    [renameChatMutation],
  );

  const handleDeleteChat = useCallback(
    async (chatId: string) => {
      await deleteChatMutation.mutateAsync(chatId).catch(() => undefined);
    },
    [deleteChatMutation],
  );

  const handleSelectFile = useCallback(
    (filePath: string) => {
      if (!validActiveChatId) return;
      if (filePath === selectedFilePath) {
        void fileContentQuery.refetch();
        return;
      }
      setSelectedFilePath(filePath);
    },
    [fileContentQuery, selectedFilePath, validActiveChatId],
  );

  const handleTurnFinished = useCallback(async () => {
    if (!validActiveChatId) return;
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.chats }),
      queryClient.invalidateQueries({
        queryKey: queryKeys.chatDetail(validActiveChatId),
      }),
      queryClient.invalidateQueries({
        queryKey: queryKeys.sandbox(validActiveChatId),
      }),
      queryClient.invalidateQueries({
        queryKey: queryKeys.workspaceFiles(validActiveChatId),
      }),
      queryClient.invalidateQueries({
        queryKey: queryKeys.previewStatus(validActiveChatId),
      }),
    ]);
  }, [queryClient, validActiveChatId]);

  const handleToolActivity = useCallback(() => {
    if (!validActiveChatId) return;
    if (filesRefreshTimerRef.current !== null) {
      window.clearTimeout(filesRefreshTimerRef.current);
    }
    const targetChatId = validActiveChatId;
    filesRefreshTimerRef.current = window.setTimeout(() => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.workspaceFiles(targetChatId),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.previewStatus(targetChatId),
      });
    }, 800);
  }, [queryClient, validActiveChatId]);

  const handleHarnessSettingsChange = useCallback(
    async (harness: HarnessId, model: string) => {
      if (!validActiveChatId) return;
      await updateHarnessSettingsMutation
        .mutateAsync({ chatId: validActiveChatId, harness, model })
        .catch(() => undefined);
    },
    [updateHarnessSettingsMutation, validActiveChatId],
  );

  const handleVerifySandbox = useCallback(async () => {
    if (!validActiveChatId) return;
    await verifySandboxMutation.mutateAsync(validActiveChatId).catch(() => undefined);
  }, [validActiveChatId, verifySandboxMutation]);

  const handleResetSandbox = useCallback(async () => {
    if (!validActiveChatId) return;
    await resetSandboxMutation.mutateAsync(validActiveChatId).catch(() => undefined);
  }, [resetSandboxMutation, validActiveChatId]);

  const handleRetryQueries = useCallback(() => {
    setDismissedQueryError(false);
    setActionError(null);
    void harnessesQuery.refetch();
    void chatsQuery.refetch();
    if (validActiveChatId) {
      void chatDetailQuery.refetch();
    }
  }, [chatDetailQuery, chatsQuery, harnessesQuery, validActiveChatId]);

  const isBootstrapping =
    (chatsQuery.isPending || (chatsQuery.isError && chatsQuery.isFetching)) &&
    chats.length === 0;
  const loadingChat =
    validActiveChatId !== null && chatDetailQuery.isLoading && !chatDetail;
  const queryError =
    chatsQuery.error ?? harnessesQuery.error ?? chatDetailQuery.error ?? null;
  const showQueryError =
    queryError !== null &&
    !dismissedQueryError &&
    !chatsQuery.isFetching &&
    !harnessesQuery.isFetching &&
    !chatDetailQuery.isFetching;
  const rawQueryError =
    queryError instanceof Error
      ? queryError.message
      : queryError
        ? 'Failed to connect to assistant service'
        : null;
  const appError = actionError ?? (showQueryError ? rawQueryError : null);

  const initialUiMessages: UIMessage[] = useMemo(
    () =>
      chatDetail
        ? chatDetail.messages.map((m) => ({
            id: m.id,
            role: m.role,
            parts: m.parts as UIMessage['parts'],
            metadata: m.metadata ?? undefined,
          }))
        : [],
    [chatDetail?.messages],
  );

  const apiConfigured = harnessesInfo?.configured ?? true;
  const activeHarnessLabel = chatDetail
    ? (HARNESS_CATALOG[chatDetail.chat.defaultHarness]?.label ??
      chatDetail.chat.defaultHarness)
    : null;
  const systemThemeLabel = `System theme (Currently ${resolvedTheme})`;

  const effectiveSidebarWidth = showSidebar
    ? Math.min(sidebarWidth, Math.max(200, Math.round(viewportWidth * 0.25)))
    : 0;
  const reservedCenterAndResizers = 340 + (showSidebar ? 6 : 0) + (showWorkspace ? 6 : 0);
  const maxWorkspaceFit = Math.max(
    300,
    viewportWidth - effectiveSidebarWidth - reservedCenterAndResizers,
  );
  const effectiveWorkspaceWidth = showWorkspace
    ? Math.min(workspaceWidth, maxWorkspaceFit)
    : 0;

  return (
    <TooltipProvider>
      <div className="flex h-dvh w-screen overflow-hidden bg-background text-foreground">
        {/* Smoothly collapsible & resizable left conversation sidebar */}
        <div
          aria-hidden={!showSidebar}
          inert={!showSidebar ? true : undefined}
          style={{ width: `${effectiveSidebarWidth}px` }}
          className={cn(
            'h-full shrink-0 overflow-hidden',
            activeDrag === 'sidebar'
              ? 'transition-none'
              : 'transition-[width,opacity] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
            showSidebar ? 'opacity-100' : 'opacity-0',
          )}
        >
          <ChatSidebar
            chats={chats}
            activeChatId={validActiveChatId}
            creating={createChatMutation.isPending}
            loading={chatsQuery.isPending && chats.length === 0}
            onSelectChat={(id) => {
              handleSelectChat(id);
            }}
            onCreateChat={() => {
              void handleCreateChat();
            }}
            onRenameChat={handleRenameChat}
            onDeleteChat={handleDeleteChat}
          />
        </div>

        {showSidebar && (
          <div
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            aria-label="Resize sidebar"
            aria-valuemin={MIN_SIDEBAR_WIDTH}
            aria-valuemax={MAX_SIDEBAR_WIDTH}
            aria-valuenow={sidebarWidth}
            data-dragging={activeDrag === 'sidebar'}
            onPointerDown={(e) => startResize('sidebar', e)}
            onKeyDown={(e) => handleSplitterKeyDown('sidebar', e)}
            onDoubleClick={() => resetPaneWidth('sidebar')}
            title="Drag or use arrow keys to resize • Double-click to reset"
            className="pane-resizer"
          />
        )}

        {/* Primary center column */}
        <main className="flex min-w-[320px] flex-1 flex-col bg-background">
          <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border bg-background/85 px-3 backdrop-blur-xs">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={showSidebar ? 'Hide sidebar (⌘B)' : 'Show sidebar (⌘B)'}
                    onClick={() => setShowSidebar((v) => !v)}
                    className="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <PanelLeft className="size-4" aria-hidden="true" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {showSidebar ? 'Hide sidebar (⌘B)' : 'Show sidebar (⌘B)'}
                </TooltipContent>
              </Tooltip>

              <h1 className="min-w-0 flex-1 truncate text-sm font-semibold tracking-tight text-foreground">
                {chatDetail?.chat.title ?? 'Agent Workspace'}
              </h1>

              {activeHarnessLabel && (
                <span className="hidden shrink-0 whitespace-nowrap rounded-full border border-border/70 bg-secondary/80 px-2.5 py-0.5 text-[11px] font-medium text-secondary-foreground xl:inline-flex">
                  {activeHarnessLabel}
                </span>
              )}

              {chatDetail && (chatDetail.chat.totalCostUsd ?? 0) > 0 && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="inline-flex shrink-0 whitespace-nowrap items-center rounded-full border border-border/70 bg-card px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">
                      {formatCostUsd(chatDetail.chat.totalCostUsd ?? 0)}
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    Total conversation API cost
                  </TooltipContent>
                </Tooltip>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {/* Compact dropdown theme switcher */}
              <DropdownMenu>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        aria-label="Color theme"
                        className="inline-flex size-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      >
                        {preference === 'light' ? (
                          <Sun className="size-4" aria-hidden="true" />
                        ) : preference === 'dark' ? (
                          <Moon className="size-4" aria-hidden="true" />
                        ) : (
                          <Monitor className="size-4" aria-hidden="true" />
                        )}
                      </button>
                    </DropdownMenuTrigger>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    {preference === 'system'
                      ? systemThemeLabel
                      : preference === 'light'
                        ? 'Light theme'
                        : 'Dark theme'}
                  </TooltipContent>
                </Tooltip>
                <DropdownMenuContent align="end" sideOffset={6} className="w-52">
                  {(
                    [
                      { id: 'system', label: systemThemeLabel, icon: Monitor },
                      { id: 'light', label: 'Light theme', icon: Sun },
                      { id: 'dark', label: 'Dark theme', icon: Moon },
                    ] as const satisfies ReadonlyArray<{
                      id: ThemePreference;
                      label: string;
                      icon: typeof Sun;
                    }>
                  ).map(({ id, label, icon: Icon }) => (
                    <DropdownMenuItem
                      key={id}
                      onSelect={() => setPreference(id)}
                      className="flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="flex items-center gap-2">
                        <Icon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                        <span>{label}</span>
                      </span>
                      {preference === id && (
                        <Check className="size-3.5 text-primary" aria-hidden="true" />
                      )}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>

              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={
                      showWorkspace
                        ? 'Hide project panel (⌘\\)'
                        : 'Show project panel (⌘\\)'
                    }
                    onClick={() => setShowWorkspace((v) => !v)}
                    className="inline-flex size-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <PanelRight className="size-4" aria-hidden="true" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {showWorkspace ? 'Hide preview & files (⌘\\)' : 'Show preview & files (⌘\\)'}
                </TooltipContent>
              </Tooltip>
            </div>
          </header>

          {!apiConfigured && (
            <div
              role="status"
              className="flex items-center gap-2 border-b border-amber-500/25 bg-amber-500/10 px-4 py-2 text-xs text-amber-900 dark:text-amber-200"
            >
              <KeyRound className="size-3.5 shrink-0" aria-hidden="true" />
              <span>
                Assistant API credentials aren&apos;t configured on the server yet. Add your API key to begin.
              </span>
            </div>
          )}

          {appError && (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 border-b border-destructive/25 bg-destructive/10 px-4 py-2 text-xs text-destructive"
            >
              <span>{sanitizeUserError(appError)}</span>
              <div className="flex items-center gap-1.5">
                {showQueryError && (
                  <button
                    type="button"
                    onClick={handleRetryQueries}
                    className="rounded-full px-2 py-0.5 font-medium transition-colors hover:bg-destructive/15"
                  >
                    Retry
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setActionError(null);
                    setDismissedQueryError(true);
                  }}
                  className="rounded-full px-2 py-0.5 font-medium transition-colors hover:bg-destructive/15"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {isBootstrapping ? (
            <div
              role="status"
              className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center"
            >
              <div
                className="h-6 w-6 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-primary"
                aria-hidden="true"
              />
              <div className="space-y-1">
                <p className="text-sm font-medium text-foreground">
                  Connecting to workspace…
                </p>
                <p className="text-xs text-muted-foreground">
                  Starting assistant service and loading conversations.
                </p>
              </div>
            </div>
          ) : loadingChat && !chatDetail ? (
            <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
              Loading conversation…
            </div>
          ) : chatDetail ? (
            <ChatPane
              key={chatDetail.chat.id}
              chat={chatDetail.chat}
              sandbox={sandbox}
              activeTurn={chatDetail.activeTurn}
              initialMessages={initialUiMessages}
              apiConfigured={apiConfigured}
              onTurnFinished={handleTurnFinished}
              onToolActivity={handleToolActivity}
              onHarnessSettingsChange={handleHarnessSettingsChange}
            />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
              <div className="flex size-12 items-center justify-center rounded-2xl border border-primary/20 bg-primary/10 text-primary shadow-xs">
                <Sparkles className="size-6" aria-hidden="true" />
              </div>
              <div className="max-w-sm space-y-1.5">
                <h2 className="text-base font-semibold tracking-tight text-foreground">
                  Create a new project
                </h2>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Start a conversation to build web apps, automate tasks, and preview results live.
                </p>
              </div>
              <button
                type="button"
                disabled={createChatMutation.isPending}
                onClick={() => {
                  void handleCreateChat();
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-5 text-xs font-medium text-primary-foreground shadow-xs transition-all hover:opacity-92 disabled:opacity-50"
              >
                <Plus className="size-4" aria-hidden="true" />
                <span>{createChatMutation.isPending ? 'Starting…' : 'New chat'}</span>
              </button>
            </div>
          )}
        </main>

        {showWorkspace && (
          <div
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            aria-label="Resize project panel"
            aria-valuemin={MIN_WORKSPACE_WIDTH}
            aria-valuemax={MAX_WORKSPACE_WIDTH}
            aria-valuenow={workspaceWidth}
            data-dragging={activeDrag === 'workspace'}
            onPointerDown={(e) => startResize('workspace', e)}
            onKeyDown={(e) => handleSplitterKeyDown('workspace', e)}
            onDoubleClick={() => resetPaneWidth('workspace')}
            title="Drag or use arrow keys to resize • Double-click to reset"
            className="pane-resizer"
          />
        )}

        {/* Collapsible & resizable right Workspace panel */}
        <div
          aria-hidden={!showWorkspace}
          inert={!showWorkspace ? true : undefined}
          style={{ width: `${effectiveWorkspaceWidth}px` }}
          className={cn(
            'h-full shrink-0 overflow-hidden',
            activeDrag === 'workspace'
              ? 'transition-none'
              : 'transition-[width,opacity] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
            showWorkspace ? 'opacity-100' : 'opacity-0',
          )}
        >
          <WorkspacePanel
            chatId={validActiveChatId}
            sandbox={sandbox}
            isTurnActive={isActiveTurn}
            files={files}
            filesLoading={sandbox?.status === 'ready' && filesQuery.isLoading}
            filesError={
              sandbox?.status === 'ready' && filesQuery.error
                ? filesQuery.error instanceof Error
                  ? filesQuery.error.message
                  : 'Failed to inspect workspace files'
                : null
            }
            selectedFilePath={selectedFilePath}
            selectedFileContent={
              selectedFilePath ? (fileContentQuery.data ?? null) : null
            }
            fileContentLoading={
              selectedFilePath !== null && fileContentQuery.isLoading
            }
            fileContentError={
              selectedFilePath !== null && fileContentQuery.error
                ? fileContentQuery.error instanceof Error
                  ? fileContentQuery.error.message
                  : 'Failed to open file'
                : null
            }
            previewStatus={previewStatus}
            previewDocContent={
              previewDocPath ? (previewDocQuery.data ?? null) : null
            }
            previewDocLoading={
              previewDocPath !== null && previewDocQuery.isLoading
            }
            previewDocError={
              previewDocPath !== null && previewDocQuery.error
                ? previewDocQuery.error instanceof Error
                  ? previewDocQuery.error.message
                  : 'Failed to preview file'
                : null
            }
            verifyingSandbox={verifySandboxMutation.isPending}
            recreatingSandbox={resetSandboxMutation.isPending}
            isResizing={activeDrag !== null}
            resolvedTheme={resolvedTheme}
            onRefreshFiles={() => {
              if (validActiveChatId) {
                void queryClient.invalidateQueries({
                  queryKey: queryKeys.workspaceFiles(validActiveChatId),
                });
              }
            }}
            onReloadPreview={() => {
              if (validActiveChatId) {
                void queryClient.invalidateQueries({
                  queryKey: queryKeys.previewStatus(validActiveChatId),
                });
              }
            }}
            onSelectFile={(filePath) => {
              handleSelectFile(filePath);
            }}
            onVerifySandbox={() => {
              void handleVerifySandbox();
            }}
            onRecreateSandbox={() => {
              void handleResetSandbox();
            }}
          />
        </div>
      </div>
    </TooltipProvider>
  );
}
