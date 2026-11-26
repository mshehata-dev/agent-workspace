import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  HARNESS_CATALOG,
  type ChatDetailDto,
  type ChatSummaryDto,
  type HarnessId,
  type SandboxDto,
  type WorkspaceFileContentDto,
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
import { ApiError, apiClient, type HarnessesCatalogResponse } from '@/lib/api';
import { sanitizeUserError } from '@/lib/humanize';
import { useTheme, type ThemePreference } from '@/lib/theme';
import { cn } from '@/lib/utils';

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

export function App() {
  const { preference, resolvedTheme, setPreference } = useTheme();

  const [chats, setChats] = useState<ChatSummaryDto[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(() =>
    readInitialChatId(),
  );
  const [chatDetail, setChatDetail] = useState<ChatDetailDto | null>(null);
  const [sandbox, setSandbox] = useState<SandboxDto | null>(null);
  const [harnessesInfo, setHarnessesInfo] =
    useState<HarnessesCatalogResponse | null>(null);

  const [creatingChat, setCreatingChat] = useState(false);
  const [loadingChat, setLoadingChat] = useState(false);
  const [appError, setAppError] = useState<string | null>(null);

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

  const [files, setFiles] = useState<WorkspaceFileNode[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [selectedFileContent, setSelectedFileContent] =
    useState<WorkspaceFileContentDto | null>(null);
  const [fileContentLoading, setFileContentLoading] = useState(false);
  const [fileContentError, setFileContentError] = useState<string | null>(null);
  const [verifyingSandbox, setVerifyingSandbox] = useState(false);
  const [resettingSandbox, setResettingSandbox] = useState(false);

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

  const refreshChats = useCallback(async (): Promise<ChatSummaryDto[]> => {
    const list = await apiClient.listChats();
    setChats(list);
    return list;
  }, []);

  const syncSandboxState = useCallback(
    (chatId: string, next: SandboxDto | null) => {
      setSandbox((prev) => (isSameSandboxState(prev, next) ? prev : next));
      const nextStatus = next?.status ?? null;
      setChats((prev) =>
        prev.map((c) =>
          c.id === chatId && c.sandboxStatus !== nextStatus
            ? { ...c, sandboxStatus: nextStatus }
            : c,
        ),
      );
    },
    [],
  );

  const refreshWorkspaceFiles = useCallback(async (chatId: string) => {
    setFilesLoading(true);
    setFilesError(null);
    try {
      const nextFiles = await apiClient.listWorkspaceFiles(chatId);
      setFiles(nextFiles);
    } catch (err) {
      setFilesError(
        err instanceof Error ? err.message : 'Failed to inspect workspace files',
      );
    } finally {
      setFilesLoading(false);
    }
  }, []);

  const loadChatDetail = useCallback(
    async (chatId: string) => {
      setLoadingChat(true);
      setAppError(null);
      try {
        const detail = await apiClient.getChatDetail(chatId);
        setChatDetail(detail);
        syncSandboxState(chatId, detail.sandbox);

        if (detail.sandbox?.status === 'ready') {
          await refreshWorkspaceFiles(chatId);
        } else {
          setFiles([]);
        }
      } catch (err) {
        setAppError(
          err instanceof Error ? err.message : 'Failed to load conversation',
        );
      } finally {
        setLoadingChat(false);
      }
    },
    [refreshWorkspaceFiles, syncSandboxState],
  );

  // Initial bootstrap: harness config + conversation list + active chat selection.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [catalog, list] = await Promise.all([
          apiClient.getHarnesses(),
          refreshChats(),
        ]);
        if (cancelled) return;
        setHarnessesInfo(catalog);

        const targetId =
          activeChatId && list.some((c) => c.id === activeChatId)
            ? activeChatId
            : (list[0]?.id ?? null);

        setActiveChatId(targetId);
        persistActiveChatId(targetId);

        if (targetId) {
          await loadChatDetail(targetId);
        }
      } catch (err) {
        if (!cancelled) {
          setAppError(
            err instanceof Error
              ? err.message
              : 'Failed to connect to assistant service',
          );
        }
      }
    })();

    return () => {
      cancelled = true;
    };
    // Run once on initial mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Poll environment status while preparing or while a turn is active.
  useEffect(() => {
    const turnStatus = chatDetail?.activeTurn?.status;
    const isTurnActive =
      turnStatus === 'STARTING_SANDBOX' || turnStatus === 'RUNNING';
    const isSandboxTransitioning =
      sandbox?.status === 'creating' ||
      sandbox?.status === 'warm' ||
      sandbox?.status === 'stopping';

    if (!activeChatId || (!isTurnActive && !isSandboxTransitioning)) {
      return;
    }

    const timer = window.setInterval(() => {
      void (async () => {
        try {
          const next = await apiClient.getSandboxStatus(activeChatId);
          if (next) {
            syncSandboxState(activeChatId, next);
          }
        } catch {
          // Ignore transient polling failures
        }
      })();
    }, 2500);

    return () => window.clearInterval(timer);
  }, [activeChatId, chatDetail?.activeTurn?.status, sandbox?.status, syncSandboxState]);

  const handleSelectChat = useCallback(
    async (chatId: string) => {
      if (chatId === activeChatId && chatDetail?.chat.id === chatId) return;
      setActiveChatId(chatId);
      persistActiveChatId(chatId);
      setFiles([]);
      setSelectedFilePath(null);
      setSelectedFileContent(null);
      setFileContentError(null);
      await loadChatDetail(chatId);
    },
    [activeChatId, chatDetail?.chat.id, loadChatDetail],
  );

  const handleCreateChat = useCallback(async () => {
    setCreatingChat(true);
    setAppError(null);
    try {
      const created = await apiClient.createChat({});
      await refreshChats();
      setActiveChatId(created.id);
      persistActiveChatId(created.id);
      setSelectedFilePath(null);
      setSelectedFileContent(null);
      setFiles([]);
      await loadChatDetail(created.id);
    } catch (err) {
      setAppError(
        err instanceof Error ? err.message : 'Failed to create conversation',
      );
    } finally {
      setCreatingChat(false);
    }
  }, [loadChatDetail, refreshChats]);

  const handleRenameChat = useCallback(
    async (chatId: string, title: string) => {
      const updated = await apiClient.updateChat(chatId, { title });
      setChats((prev) => prev.map((c) => (c.id === chatId ? updated : c)));
      if (chatDetail?.chat.id === chatId) {
        setChatDetail((prev) => (prev ? { ...prev, chat: updated } : prev));
      }
    },
    [chatDetail?.chat.id],
  );

  const handleDeleteChat = useCallback(
    async (chatId: string) => {
      try {
        await apiClient.deleteChat(chatId);
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 404)) {
          setAppError(
            err instanceof Error ? err.message : 'Failed to delete conversation',
          );
          return;
        }
      }
      const updatedList = await refreshChats();
      if (activeChatId === chatId) {
        const nextId = updatedList[0]?.id ?? null;
        setActiveChatId(nextId);
        persistActiveChatId(nextId);
        setSelectedFilePath(null);
        setSelectedFileContent(null);
        if (nextId) {
          await loadChatDetail(nextId);
        } else {
          setChatDetail(null);
          setSandbox(null);
          setFiles([]);
        }
      }
    },
    [activeChatId, loadChatDetail, refreshChats],
  );

  const handleSelectFile = useCallback(
    async (filePath: string) => {
      if (!activeChatId) return;
      setSelectedFilePath(filePath);
      setFileContentLoading(true);
      setFileContentError(null);
      try {
        const content = await apiClient.readWorkspaceFile(activeChatId, filePath);
        setSelectedFileContent(content);
      } catch (err) {
        setFileContentError(
          err instanceof Error ? err.message : 'Failed to open file',
        );
        setSelectedFileContent(null);
      } finally {
        setFileContentLoading(false);
      }
    },
    [activeChatId],
  );

  const handleTurnFinished = useCallback(async () => {
    if (!activeChatId) return;
    await Promise.all([refreshChats(), loadChatDetail(activeChatId)]);
  }, [activeChatId, loadChatDetail, refreshChats]);

  const handleToolActivity = useCallback(() => {
    if (!activeChatId) return;
    if (filesRefreshTimerRef.current !== null) {
      window.clearTimeout(filesRefreshTimerRef.current);
    }
    filesRefreshTimerRef.current = window.setTimeout(() => {
      void refreshWorkspaceFiles(activeChatId);
    }, 800);
  }, [activeChatId, refreshWorkspaceFiles]);

  const handleHarnessSettingsChange = useCallback(
    async (harness: HarnessId, model: string) => {
      if (!activeChatId) return;
      setChats((prev) =>
        prev.map((c) =>
          c.id === activeChatId
            ? { ...c, defaultHarness: harness, defaultModel: model }
            : c,
        ),
      );
      setChatDetail((prev) =>
        prev && prev.chat.id === activeChatId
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
      try {
        const updated = await apiClient.updateChat(activeChatId, {
          defaultHarness: harness,
          defaultModel: model,
        });
        setChats((prev) => prev.map((c) => (c.id === activeChatId ? updated : c)));
        setChatDetail((prev) =>
          prev && prev.chat.id === activeChatId
            ? { ...prev, chat: updated }
            : prev,
        );
      } catch {
        // Explicit harness + model also accompany every turn submission
      }
    },
    [activeChatId],
  );

  const handleVerifySandbox = useCallback(async () => {
    if (!activeChatId) return;
    setVerifyingSandbox(true);
    try {
      const next = await apiClient.getSandboxStatus(activeChatId);
      syncSandboxState(activeChatId, next);
      if (next?.status === 'ready') {
        await refreshWorkspaceFiles(activeChatId);
      }
    } catch (err) {
      setAppError(
        err instanceof Error ? err.message : 'Failed to inspect project workspace',
      );
    } finally {
      setVerifyingSandbox(false);
    }
  }, [activeChatId, refreshWorkspaceFiles, syncSandboxState]);

  const handleResetSandbox = useCallback(async () => {
    if (!activeChatId) return;
    setResettingSandbox(true);
    try {
      const next = await apiClient.resetSandbox(activeChatId);
      syncSandboxState(activeChatId, next);
      setSelectedFilePath(null);
      setSelectedFileContent(null);
      await Promise.all([refreshChats(), refreshWorkspaceFiles(activeChatId)]);
    } catch (err) {
      setAppError(
        err instanceof Error ? err.message : 'Failed to restart project workspace',
      );
    } finally {
      setResettingSandbox(false);
    }
  }, [activeChatId, refreshChats, refreshWorkspaceFiles, syncSandboxState]);

  const initialUiMessages: UIMessage[] = chatDetail
    ? chatDetail.messages.map((m) => ({
        id: m.id,
        role: m.role,
        parts: m.parts as UIMessage['parts'],
        metadata: m.metadata ?? undefined,
      }))
    : [];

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
            activeChatId={activeChatId}
            creating={creatingChat}
            onSelectChat={(id) => {
              void handleSelectChat(id);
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
              <button
                type="button"
                onClick={() => setAppError(null)}
                className="rounded-full px-2 py-0.5 font-medium transition-colors hover:bg-destructive/15"
              >
                Dismiss
              </button>
            </div>
          )}

          {loadingChat && !chatDetail ? (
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
                disabled={creatingChat}
                onClick={() => {
                  void handleCreateChat();
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-5 text-xs font-medium text-primary-foreground shadow-xs transition-all hover:opacity-92 disabled:opacity-50"
              >
                <Plus className="size-4" aria-hidden="true" />
                <span>{creatingChat ? 'Starting…' : 'New chat'}</span>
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
            chatId={activeChatId}
            sandbox={sandbox}
            isTurnActive={
              chatDetail?.activeTurn?.status === 'RUNNING' ||
              chatDetail?.activeTurn?.status === 'STARTING_SANDBOX'
            }
            files={files}
            filesLoading={filesLoading}
            filesError={filesError}
            selectedFilePath={selectedFilePath}
            selectedFileContent={selectedFileContent}
            fileContentLoading={fileContentLoading}
            fileContentError={fileContentError}
            verifyingSandbox={verifyingSandbox}
            recreatingSandbox={resettingSandbox}
            isResizing={activeDrag !== null}
            resolvedTheme={resolvedTheme}
            onRefreshFiles={() => {
              if (activeChatId) void refreshWorkspaceFiles(activeChatId);
            }}
            onSelectFile={(filePath) => {
              void handleSelectFile(filePath);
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
