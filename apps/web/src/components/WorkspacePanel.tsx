import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type {
  PreviewStatusDto,
  SandboxDto,
  SandboxStatus,
  WorkspaceFileContentDto,
  WorkspaceFileNode,
} from '@agent-workspace/shared';
import type { BundledLanguage } from 'shiki';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  ExternalLink,
  Eye,
  FileCode2,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  FolderTree,
  Globe,
  Monitor,
  PanelLeft,
  RefreshCw,
  RotateCcw,
  Search,
  Smartphone,
  Tablet,
  X,
} from 'lucide-react';
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockCopyButton,
  CodeBlockFilename,
  CodeBlockHeader,
  CodeBlockTitle,
} from '@/components/ai-elements/code-block';
import { MessageResponse } from '@/components/ai-elements/message';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { apiClient } from '@/lib/api';
import {
  formatDisplayPath,
  formatFileSize,
  formatTreeNodeName,
  sanitizeUserError,
} from '@/lib/humanize';
import type { ResolvedTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { resolveWorkspacePreviewMode } from '@/lib/workspace-preview';
import { ConfirmDialog } from './ConfirmDialog';

type WorkspaceTab = 'preview' | 'files';
type PreviewViewport = 'desktop' | 'tablet' | 'mobile';

const FILE_TREE_WIDTH_KEY = 'agent-workspace:file-tree-width';
const DEFAULT_FILE_TREE_WIDTH = 208;
const MIN_FILE_TREE_WIDTH = 120;
const MAX_FILE_TREE_WIDTH = 360;
const KEYBOARD_RESIZE_STEP = 16;

function readInitialFileTreeWidth(): number {
  if (typeof window === 'undefined') return DEFAULT_FILE_TREE_WIDTH;
  try {
    const raw = window.localStorage.getItem(FILE_TREE_WIDTH_KEY);
    const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
    if (Number.isFinite(parsed)) {
      return Math.min(MAX_FILE_TREE_WIDTH, Math.max(MIN_FILE_TREE_WIDTH, parsed));
    }
  } catch {
    // Ignore storage read errors
  }
  return DEFAULT_FILE_TREE_WIDTH;
}

interface WorkspacePanelProps {
  chatId: string | null;
  sandbox: SandboxDto | null;
  isTurnActive?: boolean;
  files: WorkspaceFileNode[];
  filesLoading: boolean;
  filesError: string | null;
  selectedFilePath: string | null;
  selectedFileContent: WorkspaceFileContentDto | null;
  fileContentLoading: boolean;
  fileContentError: string | null;
  previewStatus?: PreviewStatusDto | null;
  previewDocContent?: WorkspaceFileContentDto | null;
  previewDocLoading?: boolean;
  previewDocError?: string | null;
  verifyingSandbox: boolean;
  recreatingSandbox: boolean;
  isResizing?: boolean;
  resolvedTheme?: ResolvedTheme;
  onRefreshFiles: () => void;
  onReloadPreview?: () => void;
  onSelectFile: (filePath: string) => void;
  onVerifySandbox: () => void;
  onRecreateSandbox: () => void;
}

const EXTENSION_LANGUAGE_MAP: Record<string, BundledLanguage> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'jsx',
  json: 'json',
  css: 'css',
  scss: 'scss',
  html: 'html',
  md: 'markdown',
  mdx: 'mdx',
  yml: 'yaml',
  yaml: 'yaml',
  sh: 'bash',
  bash: 'bash',
  zsh: 'zsh',
  py: 'python',
  sql: 'sql',
  toml: 'toml',
  xml: 'xml',
  dockerfile: 'dockerfile',
  env: 'dotenv',
};

function inferLanguage(filePath: string): BundledLanguage {
  const base = filePath.split('/').pop()?.toLowerCase() ?? '';
  if (base === 'dockerfile' || base.startsWith('dockerfile.')) {
    return 'dockerfile';
  }
  if (base.startsWith('.env')) {
    return 'dotenv';
  }
  const ext = base.includes('.') ? (base.split('.').pop() ?? '') : '';
  return EXTENSION_LANGUAGE_MAP[ext] ?? 'log';
}

function getFileIcon(name: string) {
  const ext = name.includes('.') ? (name.split('.').pop()?.toLowerCase() ?? '') : '';
  if (ext === 'json' || ext === 'yaml' || ext === 'yml' || ext === 'toml') {
    return <FileJson className="size-3.5 shrink-0 text-amber-500" aria-hidden="true" />;
  }
  if (ext === 'ts' || ext === 'tsx') {
    return <FileCode2 className="size-3.5 shrink-0 text-sky-500" aria-hidden="true" />;
  }
  if (ext === 'js' || ext === 'jsx' || ext === 'mjs') {
    return <FileCode2 className="size-3.5 shrink-0 text-yellow-500" aria-hidden="true" />;
  }
  if (ext === 'css' || ext === 'scss') {
    return <FileCode2 className="size-3.5 shrink-0 text-violet-500" aria-hidden="true" />;
  }
  if (ext === 'html') {
    return <Globe className="size-3.5 shrink-0 text-orange-500" aria-hidden="true" />;
  }
  if (ext === 'md' || ext === 'mdx' || ext === 'txt') {
    return <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />;
  }
  return <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />;
}

function getEnvironmentStatusDisplay(status: SandboxStatus | null): {
  label: string;
  dotClass: string;
  badgeClass: string;
} {
  switch (status) {
    case 'ready':
      return {
        label: 'Ready',
        dotClass: 'bg-emerald-500',
        badgeClass:
          'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
      };
    case 'creating':
    case 'warm':
      return {
        label: 'Preparing',
        dotClass: 'bg-amber-500 animate-pulse',
        badgeClass:
          'border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-300',
      };
    case 'stopping':
      return {
        label: 'Stopping',
        dotClass: 'bg-amber-500 animate-pulse',
        badgeClass:
          'border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-300',
      };
    case 'error':
      return {
        label: 'Needs reset',
        dotClass: 'bg-rose-500',
        badgeClass: 'border-destructive/30 bg-destructive/10 text-destructive',
      };
    default:
      return {
        label: 'Idle',
        dotClass: 'bg-muted-foreground/50',
        badgeClass: 'border-border bg-secondary text-secondary-foreground',
      };
  }
}

function countAllFiles(nodes: WorkspaceFileNode[]): number {
  let count = 0;
  for (const node of nodes) {
    if (node.type === 'file') {
      count += 1;
    } else if (node.children) {
      count += countAllFiles(node.children);
    }
  }
  return count;
}

function collectDirectoryPaths(nodes: WorkspaceFileNode[]): string[] {
  const paths: string[] = [];
  for (const node of nodes) {
    if (node.type === 'directory') {
      paths.push(node.path);
      if (node.children) {
        paths.push(...collectDirectoryPaths(node.children));
      }
    }
  }
  return paths;
}

function filterTreeNodes(
  nodes: WorkspaceFileNode[],
  query: string,
): WorkspaceFileNode[] {
  const lower = query.trim().toLowerCase();
  if (!lower) return nodes;

  const filtered: WorkspaceFileNode[] = [];
  for (const node of nodes) {
    const display = formatTreeNodeName(node.name, node.path).toLowerCase();
    if (node.type === 'file') {
      if (
        node.name.toLowerCase().includes(lower) ||
        node.path.toLowerCase().includes(lower) ||
        display.includes(lower)
      ) {
        filtered.push(node);
      }
    } else {
      const children = node.children ? filterTreeNodes(node.children, lower) : [];
      if (
        node.name.toLowerCase().includes(lower) ||
        display.includes(lower) ||
        children.length > 0
      ) {
        filtered.push({ ...node, children });
      }
    }
  }
  return filtered;
}

interface FileTreeNodeProps {
  node: WorkspaceFileNode;
  depth: number;
  expandedDirs: Set<string>;
  forceExpand: boolean;
  selectedFilePath: string | null;
  onToggleDir: (dirPath: string) => void;
  onSelectFile: (filePath: string) => void;
}

function FileTreeNode({
  node,
  depth,
  expandedDirs,
  forceExpand,
  selectedFilePath,
  onToggleDir,
  onSelectFile,
}: FileTreeNodeProps) {
  const isDir = node.type === 'directory';
  const isExpanded = isDir && (forceExpand || expandedDirs.has(node.path));
  const isSelected = !isDir && selectedFilePath === node.path;
  const displayName = formatTreeNodeName(node.name, node.path);

  return (
    <li>
      <button
        type="button"
        onClick={() => {
          if (isDir) {
            onToggleDir(node.path);
          } else {
            onSelectFile(node.path);
          }
        }}
        aria-expanded={isDir ? isExpanded : undefined}
        aria-current={isSelected ? 'true' : undefined}
        style={{ paddingInlineStart: `${depth * 12 + 8}px` }}
        className={cn(
          'flex w-full items-center gap-1.5 rounded-lg py-1.5 pr-2 text-left text-xs transition-colors',
          isSelected
            ? 'bg-primary/12 font-medium text-primary'
            : 'text-foreground/90 hover:bg-accent/70',
        )}
      >
        {isDir ? (
          <>
            {isExpanded ? (
              <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            ) : (
              <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            )}
            {isExpanded ? (
              <FolderOpen className="size-3.5 shrink-0 text-amber-500" aria-hidden="true" />
            ) : (
              <Folder className="size-3.5 shrink-0 text-amber-500" aria-hidden="true" />
            )}
          </>
        ) : (
          <>
            <span className="size-3 shrink-0" aria-hidden="true" />
            {getFileIcon(displayName)}
          </>
        )}
        <span className="truncate font-mono text-[11px]">{displayName}</span>
      </button>

      {isDir && isExpanded && node.children && node.children.length > 0 && (
        <ul>
          {node.children.map((child) => (
            <FileTreeNode
              key={child.path}
              node={child}
              depth={depth + 1}
              expandedDirs={expandedDirs}
              forceExpand={forceExpand}
              selectedFilePath={selectedFilePath}
              onToggleDir={onToggleDir}
              onSelectFile={onSelectFile}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

const VIEWPORT_WIDTH_CLASS: Record<PreviewViewport, string> = {
  desktop: 'w-full max-w-full',
  tablet: 'w-full max-w-[768px]',
  mobile: 'w-full max-w-[390px]',
};

export function WorkspacePanel({
  chatId,
  sandbox,
  isTurnActive = false,
  files,
  filesLoading,
  filesError,
  selectedFilePath,
  selectedFileContent,
  fileContentLoading,
  fileContentError,
  previewStatus = null,
  previewDocContent = null,
  previewDocLoading = false,
  previewDocError = null,
  verifyingSandbox,
  recreatingSandbox,
  isResizing = false,
  resolvedTheme = 'light',
  onRefreshFiles,
  onReloadPreview,
  onSelectFile,
  onVerifySandbox,
  onRecreateSandbox,
}: WorkspacePanelProps) {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('preview');
  const [previewTick, setPreviewTick] = useState(0);
  const [viewport, setViewport] = useState<PreviewViewport>('desktop');
  const [fileQuery, setFileQuery] = useState('');
  const [showFileTree, setShowFileTree] = useState(true);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [fileTreeWidth, setFileTreeWidth] = useState(() =>
    readInitialFileTreeWidth(),
  );
  const [draggingTree, setDraggingTree] = useState(false);
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(
    () => new Set(['src', 'apps', 'packages', 'public']),
  );

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const filesSplitRef = useRef<HTMLDivElement>(null);
  const treeDragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const isWaitingPreviewRef = useRef(false);
  const prevTabRef = useRef<WorkspaceTab>('preview');
  const prevTurnActiveRef = useRef(isTurnActive);

  const previewTabId = useId();
  const filesTabId = useId();
  const previewPanelId = useId();
  const filesPanelId = useId();

  const previewTabRef = useRef<HTMLButtonElement>(null);
  const filesTabRef = useRef<HTMLButtonElement>(null);

  const statusInfo = useMemo(
    () => getEnvironmentStatusDisplay(sandbox?.status ?? null),
    [sandbox?.status],
  );

  const initialIframeThemeRef = useRef<ResolvedTheme>(resolvedTheme);
  const previewUrl = useMemo(
    () =>
      chatId
        ? apiClient.getPreviewUrl(chatId, previewTick, initialIframeThemeRef.current)
        : '',
    [chatId, previewTick],
  );
  const openTabUrl = useMemo(
    () => (chatId ? apiClient.getPreviewUrl(chatId, undefined, resolvedTheme) : ''),
    [chatId, resolvedTheme],
  );

  useEffect(() => {
    initialIframeThemeRef.current = resolvedTheme;
    iframeRef.current?.contentWindow?.postMessage(
      { type: 'aw-theme', theme: resolvedTheme },
      '*',
    );
  }, [resolvedTheme]);

  useEffect(() => {
    if (!draggingTree) return;

    const onPointerMove = (event: PointerEvent) => {
      const drag = treeDragRef.current;
      if (!drag) return;
      const containerWidth = filesSplitRef.current?.clientWidth ?? 520;
      const maxFit = Math.min(
        MAX_FILE_TREE_WIDTH,
        Math.max(MIN_FILE_TREE_WIDTH, containerWidth - 180),
      );
      const next = Math.min(
        maxFit,
        Math.max(MIN_FILE_TREE_WIDTH, drag.startWidth + (event.clientX - drag.startX)),
      );
      setFileTreeWidth(next);
    };

    const onPointerUp = () => {
      treeDragRef.current = null;
      setDraggingTree(false);
      try {
        window.localStorage.setItem(FILE_TREE_WIDTH_KEY, String(fileTreeWidth));
      } catch {
        // Ignore storage write errors
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, [draggingTree, fileTreeWidth]);

  const startTreeResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    treeDragRef.current = {
      startX: event.clientX,
      startWidth: fileTreeWidth,
    };
    setDraggingTree(true);
  };

  const handleTreeSplitterKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const delta =
      event.key === 'ArrowRight' ? KEYBOARD_RESIZE_STEP : -KEYBOARD_RESIZE_STEP;
    const containerWidth = filesSplitRef.current?.clientWidth ?? 520;
    const maxFit = Math.min(
      MAX_FILE_TREE_WIDTH,
      Math.max(MIN_FILE_TREE_WIDTH, containerWidth - 180),
    );
    const next = Math.min(
      maxFit,
      Math.max(MIN_FILE_TREE_WIDTH, fileTreeWidth + delta),
    );
    setFileTreeWidth(next);
    try {
      window.localStorage.setItem(FILE_TREE_WIDTH_KEY, String(next));
    } catch {
      // Ignore storage write errors
    }
  };

  const resetTreeWidth = () => {
    setFileTreeWidth(DEFAULT_FILE_TREE_WIDTH);
    try {
      window.localStorage.setItem(
        FILE_TREE_WIDTH_KEY,
        String(DEFAULT_FILE_TREE_WIDTH),
      );
    } catch {
      // Ignore storage write errors
    }
  };

  const totalFilesCount = useMemo(() => countAllFiles(files), [files]);
  const hasWorkspaceFiles = totalFilesCount > 0;
  const previewMode = useMemo(
    () =>
      resolveWorkspacePreviewMode({
        sandboxReady: sandbox?.status === 'ready',
        isTurnActive,
        files,
        previewStatus,
      }),
    [files, isTurnActive, previewStatus, sandbox?.status],
  );
  const canShowLivePreview =
    previewMode.kind === 'live' || previewMode.kind === 'static';
  const allDirPaths = useMemo(() => collectDirectoryPaths(files), [files]);

  const triggerReloadPreview = () => {
    setPreviewTick((t) => t + 1);
    onReloadPreview?.();
  };

  const handleIframeLoad = () => {
    try {
      const doc = iframeRef.current?.contentDocument;
      isWaitingPreviewRef.current = Boolean(
        doc?.documentElement?.hasAttribute('data-aw-waiting'),
      );
    } catch {
      isWaitingPreviewRef.current = false;
    }
  };

  useEffect(() => {
    isWaitingPreviewRef.current = canShowLivePreview;
  }, [chatId, canShowLivePreview]);

  useEffect(() => {
    const justSwitchedToPreview =
      prevTabRef.current !== 'preview' && activeTab === 'preview';
    const turnJustFinished = prevTurnActiveRef.current && !isTurnActive;
    prevTabRef.current = activeTab;
    prevTurnActiveRef.current = isTurnActive;

    if (
      canShowLivePreview &&
      isWaitingPreviewRef.current &&
      (justSwitchedToPreview || turnJustFinished)
    ) {
      setPreviewTick((t) => t + 1);
    }
  }, [activeTab, canShowLivePreview, isTurnActive]);

  useEffect(() => {
    if (!canShowLivePreview) return;
    const onVisibilityChange = () => {
      if (!document.hidden && isWaitingPreviewRef.current) {
        setPreviewTick((t) => t + 1);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [canShowLivePreview]);
  const filteredFiles = useMemo(
    () => filterTreeNodes(files, fileQuery),
    [files, fileQuery],
  );
  const hasAnyExpanded = expandedDirs.size > 0;

  const toggleDir = (dirPath: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) {
        next.delete(dirPath);
      } else {
        next.add(dirPath);
      }
      return next;
    });
  };

  const toggleExpandAll = () => {
    if (hasAnyExpanded) {
      setExpandedDirs(new Set());
    } else {
      setExpandedDirs(new Set(allDirPaths));
    }
  };

  const handleTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const nextTab: WorkspaceTab = activeTab === 'preview' ? 'files' : 'preview';
      setActiveTab(nextTab);
      (nextTab === 'preview' ? previewTabRef : filesTabRef).current?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      setActiveTab('preview');
      previewTabRef.current?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      setActiveTab('files');
      filesTabRef.current?.focus();
    }
  };

  const displaySelectedPath = selectedFilePath
    ? formatDisplayPath(selectedFilePath)
    : null;
  const breadcrumbSegments = displaySelectedPath
    ? displaySelectedPath.split('/')
    : [];

  return (
    <section
      aria-label="Workspace"
      className="@container flex h-full min-w-0 flex-col bg-surface"
    >
      {/* Top header with segmented Preview / Files switcher & non-wrapping environment pill */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border bg-background/80 px-2.5 backdrop-blur-xs @sm:px-3">
        <div
          role="tablist"
          aria-label="Project views"
          onKeyDown={handleTabKeyDown}
          className="inline-flex shrink-0 items-center rounded-full border border-border/70 bg-muted/70 p-0.5"
        >
          <button
            ref={previewTabRef}
            id={previewTabId}
            type="button"
            role="tab"
            aria-selected={activeTab === 'preview'}
            aria-controls={previewPanelId}
            tabIndex={activeTab === 'preview' ? 0 : -1}
            onClick={() => setActiveTab('preview')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-all duration-150',
              activeTab === 'preview'
                ? 'bg-card text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Eye className="size-3.5" aria-hidden="true" />
            <span>Preview</span>
          </button>
          <button
            ref={filesTabRef}
            id={filesTabId}
            type="button"
            role="tab"
            aria-selected={activeTab === 'files'}
            aria-controls={filesPanelId}
            tabIndex={activeTab === 'files' ? 0 : -1}
            onClick={() => setActiveTab('files')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-all duration-150',
              activeTab === 'files'
                ? 'bg-card text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <FolderTree className="size-3.5" aria-hidden="true" />
            <span>Files</span>
            {totalFilesCount > 0 && (
              <span className="rounded-full bg-secondary px-1.5 py-0.2 text-[10px] tabular-nums text-muted-foreground">
                {totalFilesCount}
              </span>
            )}
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <span
            className={cn(
              'inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium',
              statusInfo.badgeClass,
            )}
            title={`Workspace status: ${statusInfo.label}`}
          >
            <span className={cn('size-1.5 shrink-0 rounded-full', statusInfo.dotClass)} />
            <span>{statusInfo.label}</span>
          </span>

          {chatId && (
            <div className="flex shrink-0 items-center gap-1">
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={onVerifySandbox}
                    disabled={verifyingSandbox || recreatingSandbox}
                    aria-label="Refresh workspace status"
                    className="inline-flex size-7 items-center justify-center rounded-full border border-border bg-card text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
                  >
                    <RefreshCw
                      className={cn('size-3.5', verifyingSandbox && 'animate-spin')}
                      aria-hidden="true"
                    />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom">Refresh workspace status</TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => setConfirmResetOpen(true)}
                    disabled={recreatingSandbox}
                    aria-label="Reset project workspace"
                    className="inline-flex size-7 items-center justify-center rounded-full border border-border bg-card text-muted-foreground transition-colors hover:border-destructive/35 hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
                  >
                    <RotateCcw
                      className={cn('size-3.5', recreatingSandbox && 'animate-spin')}
                      aria-hidden="true"
                    />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  Reset workspace (clears project files)
                </TooltipContent>
              </Tooltip>
            </div>
          )}
        </div>
      </header>

      {/* Friendly alert if the workspace stopped unexpectedly */}
      {sandbox?.status === 'error' && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 border-b border-destructive/25 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div>
              <p className="font-semibold">Project workspace needs a restart</p>
              <p className="mt-0.5 text-[11px] opacity-90">
                {sanitizeUserError(
                  sandbox.errorMessage,
                  'The project workspace stopped unexpectedly. Restart it to continue.',
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={recreatingSandbox}
            onClick={onRecreateSandbox}
            className="shrink-0 rounded-full bg-destructive px-3 py-1 text-[11px] font-medium text-destructive-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {recreatingSandbox ? 'Restarting…' : 'Restart'}
          </button>
        </div>
      )}

      {/* Preview tabpanel */}
      <div
        id={previewPanelId}
        role="tabpanel"
        aria-labelledby={previewTabId}
        hidden={activeTab !== 'preview'}
        className={cn(
          'min-h-0 flex-1 flex-col',
          activeTab === 'preview' ? 'flex' : 'hidden',
        )}
      >
        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border bg-background/60 px-3">
          <div className="flex min-w-0 items-center gap-2">
            <div className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-full border border-border/70 bg-card px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
              <span
                className={cn(
                  'size-1.5 shrink-0 rounded-full',
                  previewMode.kind === 'live' || previewMode.kind === 'static'
                    ? 'bg-emerald-500'
                    : previewMode.kind === 'document'
                      ? 'bg-sky-500'
                      : previewMode.kind === 'waiting'
                        ? 'bg-amber-500 animate-pulse'
                        : 'bg-muted-foreground/45',
                )}
                aria-hidden="true"
              />
              <span className="text-foreground/85">
                {previewMode.kind === 'live'
                  ? 'Live App'
                  : previewMode.kind === 'static'
                    ? 'Static Preview'
                    : previewMode.kind === 'document'
                      ? 'File Preview'
                      : previewMode.kind === 'waiting'
                        ? 'Starting App…'
                        : previewMode.kind === 'files-only'
                          ? 'No Live App'
                          : 'App Preview'}
              </span>
            </div>
            {previewMode.kind === 'document' && (
              <span className="truncate font-mono text-[11px] text-muted-foreground">
                {formatDisplayPath(previewMode.file.path)}
              </span>
            )}
          </div>

          {chatId &&
            (canShowLivePreview ||
              previewMode.kind === 'waiting' ||
              previewMode.kind === 'files-only') && (
              <div className="flex shrink-0 items-center gap-1.5">
                {canShowLivePreview && (
                  <div
                    role="group"
                    aria-label="Preview screen size"
                    className="inline-flex items-center rounded-full border border-border/70 bg-muted/60 p-0.5"
                  >
                    {(
                      [
                        { id: 'desktop', label: 'Desktop view', icon: Monitor },
                        { id: 'tablet', label: 'Tablet view', icon: Tablet },
                        { id: 'mobile', label: 'Mobile view', icon: Smartphone },
                      ] as const
                    ).map(({ id, label, icon: Icon }) => (
                      <button
                        key={id}
                        type="button"
                        aria-label={label}
                        aria-pressed={viewport === id}
                        title={label}
                        onClick={() => setViewport(id)}
                        className={cn(
                          'inline-flex size-6 items-center justify-center rounded-full transition-all',
                          viewport === id
                            ? 'bg-card text-foreground shadow-xs'
                            : 'text-muted-foreground hover:text-foreground',
                        )}
                      >
                        <Icon className="size-3.5" aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                )}

                <button
                  type="button"
                  onClick={triggerReloadPreview}
                  title="Reload preview"
                  className="inline-flex h-7 items-center gap-1 rounded-full border border-border/80 bg-card px-2.5 text-[11px] font-medium text-foreground/85 transition-colors hover:bg-accent hover:text-foreground"
                >
                  <RefreshCw className="size-3" aria-hidden="true" />
                  <span>Reload</span>
                </button>

                {canShowLivePreview && (
                  <a
                    href={openTabUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Open preview in new browser tab"
                    className="inline-flex size-7 items-center justify-center rounded-full border border-border/80 bg-card text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <ExternalLink className="size-3.5" aria-hidden="true" />
                    <span className="sr-only">Open preview in new browser tab</span>
                  </a>
                )}
              </div>
            )}
        </div>

        <div
          className={cn(
            'relative flex min-h-0 flex-1 items-center justify-center overflow-auto bg-surface',
            canShowLivePreview && viewport !== 'desktop' && 'p-4',
          )}
        >
          {!chatId ? (
            <div className="flex flex-col items-center gap-2 p-6 text-center">
              <Eye className="size-6 text-muted-foreground/50" aria-hidden="true" />
              <p className="text-xs text-muted-foreground">
                Start or select a conversation to see a live preview.
              </p>
            </div>
          ) : canShowLivePreview ? (
            <div
              className={cn(
                'h-full overflow-hidden transition-[max-width] duration-200 ease-out',
                VIEWPORT_WIDTH_CLASS[viewport],
                viewport !== 'desktop' &&
                  'rounded-2xl border border-border bg-background shadow-popover',
              )}
            >
              <iframe
                ref={iframeRef}
                key={`${chatId}-${previewTick}`}
                title="App preview"
                src={previewUrl}
                onLoad={handleIframeLoad}
                className={cn(
                  'size-full border-0 bg-background',
                  isResizing && 'pointer-events-none',
                )}
              />
            </div>
          ) : previewMode.kind === 'document' ? (
            <div className="scroller flex size-full flex-col overflow-auto p-4 sm:p-6">
              <div className="mx-auto flex w-full max-w-2xl flex-col gap-3">
                <div className="flex items-center justify-between gap-2 rounded-2xl border border-border bg-card px-4 py-2.5 shadow-xs">
                  <div className="flex min-w-0 items-center gap-2">
                    {getFileIcon(previewMode.file.name)}
                    <span className="truncate font-mono text-xs font-medium text-foreground">
                      {formatDisplayPath(previewMode.file.path)}
                    </span>
                    {previewDocContent && (
                      <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                        {formatFileSize(previewDocContent.size)}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onSelectFile(previewMode.file.path);
                      setActiveTab('files');
                    }}
                    className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-border/80 bg-background px-2.5 text-[11px] font-medium text-foreground/85 transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <FolderTree className="size-3" aria-hidden="true" />
                    <span>Open in Files</span>
                  </button>
                </div>

                {previewDocLoading && !previewDocContent ? (
                  <div className="flex items-center justify-center rounded-2xl border border-border bg-card p-8 text-xs text-muted-foreground shadow-xs">
                    Loading file preview…
                  </div>
                ) : previewDocError ? (
                  <div className="rounded-xl border border-destructive/25 bg-destructive/10 p-3.5 text-xs text-destructive">
                    {sanitizeUserError(previewDocError)}
                  </div>
                ) : previewDocContent ? (
                  previewMode.file.kind === 'svg' ? (
                    <div className="flex items-center justify-center rounded-2xl border border-border bg-card p-6 shadow-xs">
                      <img
                        src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(previewDocContent.content)}`}
                        alt={previewMode.file.name}
                        className="max-h-[70vh] max-w-full rounded-lg bg-background p-2"
                      />
                    </div>
                  ) : previewMode.file.kind === 'markdown' ? (
                    <div className="rounded-2xl border border-border bg-card p-5 text-sm leading-relaxed text-foreground shadow-xs">
                      <MessageResponse>{previewDocContent.content}</MessageResponse>
                    </div>
                  ) : previewMode.file.kind === 'json' ? (
                    <CodeBlock
                      code={previewDocContent.content}
                      language={inferLanguage(previewDocContent.path)}
                      showLineNumbers
                    >
                      <CodeBlockHeader className="gap-2">
                        <CodeBlockTitle className="min-w-0">
                          {getFileIcon(previewDocContent.path)}
                          <CodeBlockFilename className="truncate">
                            {formatDisplayPath(previewDocContent.path)}
                          </CodeBlockFilename>
                        </CodeBlockTitle>
                        <CodeBlockActions className="shrink-0">
                          <CodeBlockCopyButton />
                        </CodeBlockActions>
                      </CodeBlockHeader>
                    </CodeBlock>
                  ) : (
                    <article className="rounded-2xl border border-border bg-card p-5 text-sm leading-7 whitespace-pre-wrap text-foreground shadow-xs">
                      {previewDocContent.content}
                    </article>
                  )
                ) : null}
              </div>
            </div>
          ) : previewMode.kind === 'files-only' ? (
            <div className="mx-6 max-w-sm rounded-2xl border border-border bg-card p-6 text-center shadow-xs">
              <span className="mb-3 inline-flex items-center gap-1.5 rounded-full bg-secondary px-2.5 py-0.5 text-[11px] font-medium text-secondary-foreground">
                <FolderTree className="size-3" aria-hidden="true" />
                <span>Files ready</span>
              </span>
              <p className="text-sm font-semibold text-foreground">
                No live app running
              </p>
              <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                This workspace contains project files without an active web preview.
              </p>
              <div className="mt-4 flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setActiveTab('files')}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-medium text-primary-foreground shadow-xs transition-all hover:opacity-92"
                >
                  <FolderTree className="size-3.5" aria-hidden="true" />
                  <span>Open in Files</span>
                </button>
                <button
                  type="button"
                  onClick={triggerReloadPreview}
                  className="inline-flex h-8 items-center gap-1 rounded-full border border-border bg-background px-3 text-xs font-medium text-foreground/85 transition-colors hover:bg-accent"
                >
                  <RefreshCw className="size-3" aria-hidden="true" />
                  <span>Check again</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="mx-6 max-w-sm rounded-2xl border border-border bg-card p-6 text-center shadow-xs">
              <span className="mb-3 inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-2.5 py-0.5 text-[11px] font-medium text-primary">
                <span
                  className={cn(
                    'size-1.5 rounded-full bg-primary',
                    (isTurnActive ||
                      sandbox?.status === 'creating' ||
                      sandbox?.status === 'warm') &&
                      'animate-pulse',
                  )}
                />
                <span>
                  {sandbox?.status === 'creating' || sandbox?.status === 'warm'
                    ? 'Starting workspace…'
                    : isTurnActive || previewMode.kind === 'waiting'
                      ? 'Building your app…'
                      : 'Waiting for your app'}
                </span>
              </span>
              <p className="text-sm font-semibold text-foreground">
                Your live preview will appear here
              </p>
              <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                {isTurnActive && !hasWorkspaceFiles
                  ? 'Once project files are created, the live preview will load automatically in this window.'
                  : previewMode.kind === 'waiting'
                    ? 'Preparing your web app preview automatically once it is ready.'
                    : 'Ask the assistant to build or run an app, and it will render automatically in this window.'}
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Files tabpanel */}
      <div
        id={filesPanelId}
        role="tabpanel"
        aria-labelledby={filesTabId}
        hidden={activeTab !== 'files'}
        className={cn(
          'min-h-0 flex-1 flex-col',
          activeTab === 'files' ? 'flex' : 'hidden',
        )}
      >
        <div className="flex h-10 shrink-0 flex-nowrap items-center justify-between gap-2 border-b border-border bg-background/60 px-3">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-xs">
            {chatId && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={showFileTree ? 'Hide file tree' : 'Show file tree'}
                    onClick={() => setShowFileTree((v) => !v)}
                    className="inline-flex size-6.5 shrink-0 items-center justify-center rounded-full border border-border/80 bg-card text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <PanelLeft className="size-3.5" aria-hidden="true" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {showFileTree ? 'Hide file tree' : 'Show file tree'}
                </TooltipContent>
              </Tooltip>
            )}
            <span className="shrink-0 whitespace-nowrap font-medium text-foreground/85">
              Project files
            </span>
            {breadcrumbSegments.map((segment, idx) => (
              <span
                key={`${segment}-${idx}`}
                className={cn(
                  'flex items-center gap-1',
                  idx === breadcrumbSegments.length - 1
                    ? 'min-w-0 truncate'
                    : 'min-w-0 max-w-[120px]',
                )}
              >
                <span className="shrink-0 text-muted-foreground/60">/</span>
                <span
                  className={cn(
                    'truncate font-mono text-[11px]',
                    idx === breadcrumbSegments.length - 1
                      ? 'font-medium text-foreground'
                      : 'text-muted-foreground',
                  )}
                >
                  {segment}
                </span>
              </span>
            ))}
          </div>

          {chatId && (
            <div className="flex shrink-0 items-center gap-1">
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={toggleExpandAll}
                    disabled={allDirPaths.length === 0}
                    aria-label={hasAnyExpanded ? 'Collapse all folders' : 'Expand all folders'}
                    className="inline-flex size-7 items-center justify-center rounded-full border border-border/80 bg-card text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
                  >
                    {hasAnyExpanded ? (
                      <ChevronsDownUp className="size-3.5" aria-hidden="true" />
                    ) : (
                      <ChevronsUpDown className="size-3.5" aria-hidden="true" />
                    )}
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {hasAnyExpanded ? 'Collapse all folders' : 'Expand all folders'}
                </TooltipContent>
              </Tooltip>
              <button
                type="button"
                onClick={onRefreshFiles}
                disabled={filesLoading}
                className="inline-flex h-7 items-center gap-1 rounded-full border border-border/80 bg-card px-2.5 text-[11px] font-medium text-foreground/85 transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
              >
                <RefreshCw
                  className={cn('size-3', filesLoading && 'animate-spin')}
                  aria-hidden="true"
                />
                <span>Refresh</span>
              </button>
            </div>
          )}
        </div>

        {!chatId ? (
          <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
            Select a conversation to browse project files.
          </div>
        ) : (
          <div ref={filesSplitRef} className="flex min-h-0 min-w-0 flex-1">
            <aside
              aria-label="Project file tree"
              aria-hidden={!showFileTree}
              inert={!showFileTree ? true : undefined}
              style={{ width: showFileTree ? `${fileTreeWidth}px` : '0px' }}
              className={cn(
                'flex max-w-[55%] shrink-0 flex-col overflow-hidden bg-card/45',
                draggingTree
                  ? 'transition-none'
                  : 'transition-[width,opacity] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                showFileTree ? 'opacity-100' : 'opacity-0',
              )}
            >
              <div className="border-b border-border/60 p-2">
                <div className="relative flex items-center">
                  <Search
                    className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={fileQuery}
                    onChange={(e) => setFileQuery(e.target.value)}
                    placeholder="Filter files…"
                    aria-label="Filter project files"
                    className="h-7 w-full rounded-full border border-input bg-background pr-7 pl-8 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
                  />
                  {fileQuery && (
                    <button
                      type="button"
                      aria-label="Clear file filter"
                      onClick={() => setFileQuery('')}
                      className="absolute right-2 inline-flex size-4 items-center justify-center rounded-full text-muted-foreground hover:text-foreground"
                    >
                      <X className="size-3" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>

              <div className="scroller flex-1 overflow-y-auto p-2">
                {filesError ? (
                  <div className="rounded-xl border border-destructive/25 bg-destructive/10 p-2.5 text-xs text-destructive">
                    {sanitizeUserError(filesError)}
                  </div>
                ) : filteredFiles.length === 0 ? (
                  <p className="px-2 py-6 text-center text-xs text-muted-foreground">
                    {filesLoading
                      ? 'Loading project files…'
                      : fileQuery
                        ? 'No matching files found.'
                        : 'No files created yet.'}
                  </p>
                ) : (
                  <ul className="space-y-0.5">
                    {filteredFiles.map((node) => (
                      <FileTreeNode
                        key={node.path}
                        node={node}
                        depth={0}
                        expandedDirs={expandedDirs}
                        forceExpand={fileQuery.trim().length > 0}
                        selectedFilePath={selectedFilePath}
                        onToggleDir={toggleDir}
                        onSelectFile={onSelectFile}
                      />
                    ))}
                  </ul>
                )}
              </div>
            </aside>

            {showFileTree && (
              <div
                role="separator"
                tabIndex={0}
                aria-orientation="vertical"
                aria-label="Resize file tree"
                aria-valuemin={MIN_FILE_TREE_WIDTH}
                aria-valuemax={MAX_FILE_TREE_WIDTH}
                aria-valuenow={fileTreeWidth}
                data-dragging={draggingTree}
                onPointerDown={startTreeResize}
                onKeyDown={handleTreeSplitterKeyDown}
                onDoubleClick={resetTreeWidth}
                title="Drag or use arrow keys to resize • Double-click to reset"
                className="pane-resizer"
              />
            )}

            <div className="scroller min-w-0 flex-1 overflow-auto p-3.5">
              {!selectedFilePath ? (
                <div className="flex size-full flex-col items-center justify-center gap-2 text-center">
                  <FileCode2 className="size-7 text-muted-foreground/45" aria-hidden="true" />
                  <p className="text-xs font-medium text-foreground/80">
                    Choose a file to inspect its contents
                  </p>
                  <p className="max-w-xs text-[11px] text-muted-foreground">
                    Select any file from the sidebar on the left.
                  </p>
                </div>
              ) : fileContentLoading ? (
                <div className="flex size-full items-center justify-center text-xs text-muted-foreground">
                  Opening{' '}
                  <span className="ml-1 truncate font-mono">
                    {displaySelectedPath ?? selectedFilePath}
                  </span>
                  …
                </div>
              ) : fileContentError ? (
                <div className="rounded-xl border border-destructive/25 bg-destructive/10 p-3.5 text-xs text-destructive">
                  {sanitizeUserError(fileContentError)}
                </div>
              ) : selectedFileContent?.isBinary ? (
                <div className="rounded-2xl border border-border bg-card p-5 text-xs text-muted-foreground shadow-xs">
                  <p className="break-words font-mono font-medium text-foreground">
                    {formatDisplayPath(selectedFileContent.path)}
                  </p>
                  <p className="mt-1.5">
                    Binary file ({formatFileSize(selectedFileContent.size)}) cannot be previewed as text.
                  </p>
                </div>
              ) : selectedFileContent ? (
                <CodeBlock
                  code={selectedFileContent.content}
                  language={inferLanguage(selectedFileContent.path)}
                  showLineNumbers
                >
                  <CodeBlockHeader className="gap-2">
                    <CodeBlockTitle className="min-w-0">
                      {getFileIcon(selectedFileContent.path)}
                      <CodeBlockFilename className="truncate">
                        {formatDisplayPath(selectedFileContent.path)}
                      </CodeBlockFilename>
                    </CodeBlockTitle>
                    <CodeBlockActions className="shrink-0">
                      <span className="whitespace-nowrap rounded-full bg-secondary px-2 py-0.5 text-[10px] font-medium tabular-nums text-secondary-foreground">
                        {selectedFileContent.content.split('\n').length} lines
                      </span>
                      <span className="whitespace-nowrap text-[11px] tabular-nums text-muted-foreground">
                        {formatFileSize(selectedFileContent.size)}
                      </span>
                      <CodeBlockCopyButton />
                    </CodeBlockActions>
                  </CodeBlockHeader>
                </CodeBlock>
              ) : null}
            </div>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmResetOpen}
        title="Reset project workspace?"
        description="This will erase all project files in this conversation and start a fresh blank workspace. Your chat history will stay intact."
        confirmLabel="Reset workspace"
        cancelLabel="Cancel"
        destructive
        onCancel={() => setConfirmResetOpen(false)}
        onConfirm={() => {
          setConfirmResetOpen(false);
          onRecreateSandbox();
        }}
      />
    </section>
  );
}
