import { useState } from 'react';
import {
  HARNESS_CATALOG,
  type ChatSummaryDto,
  type SandboxStatus,
} from '@agent-workspace/shared';
import {
  Check,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { useOptionalChats } from '@/contexts/ChatsContext';
import { formatSandboxStatusLabel } from '@/lib/humanize';
import { cn } from '@/lib/utils';
import { ConfirmDialog } from './ConfirmDialog';

interface ChatSidebarProps {
  chats: ChatSummaryDto[];
  activeChatId: string | null;
  unreadChatIds?: ReadonlySet<string>;
  creating: boolean;
  loading?: boolean;
  onSelectChat: (chatId: string) => void;
  onCreateChat: () => void;
  onRenameChat: (chatId: string, title: string) => Promise<void>;
  onDeleteChat: (chatId: string) => Promise<void>;
}

function sandboxDotClass(status: SandboxStatus | null): string {
  switch (status) {
    case 'ready':
      return 'bg-emerald-500';
    case 'creating':
    case 'warm':
    case 'stopping':
      return 'bg-amber-500 animate-pulse';
    case 'error':
      return 'bg-rose-500';
    default:
      return 'bg-muted-foreground/45';
  }
}

export function ChatSidebar({
  chats,
  activeChatId,
  unreadChatIds,
  creating,
  loading = false,
  onSelectChat,
  onCreateChat,
  onRenameChat,
  onDeleteChat,
}: ChatSidebarProps) {
  const chatsCtx = useOptionalChats();
  const resolvedUnreadIds = unreadChatIds ?? chatsCtx?.unreadChatIds;
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [pendingDeleteChat, setPendingDeleteChat] = useState<ChatSummaryDto | null>(null);

  const startRename = (chat: ChatSummaryDto) => {
    setEditingId(chat.id);
    setDraftTitle(chat.title);
  };

  const commitRename = async (chatId: string) => {
    const trimmed = draftTitle.trim();
    setEditingId(null);
    if (!trimmed) return;
    await onRenameChat(chatId, trimmed);
  };

  return (
    <aside
      aria-label="Conversations"
      className="flex h-full w-full flex-col bg-sidebar text-sidebar-foreground"
    >
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-sidebar-border px-3.5">
        <div className="flex items-center gap-2.5">
          <div className="flex size-7 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-xs">
            <Sparkles className="size-3.5" aria-hidden="true" />
          </div>
          <span className="text-sm font-semibold tracking-tight">Agent Workspace</span>
        </div>
      </div>

      <div className="p-3">
        <button
          type="button"
          disabled={creating}
          onClick={onCreateChat}
          className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-full bg-primary px-3.5 text-xs font-medium text-primary-foreground shadow-xs transition-all hover:opacity-92 active:scale-[0.985] disabled:opacity-60"
        >
          <Plus className="size-3.5" aria-hidden="true" />
          <span>{creating ? 'Starting…' : 'New chat'}</span>
        </button>
      </div>

      <nav aria-label="Chat history" className="scroller flex-1 overflow-y-auto px-2.5 pb-3">
        {loading && chats.length === 0 ? (
          <div
            className="flex flex-col items-center gap-2 px-3 py-10 text-center"
            role="status"
            aria-label="Loading conversations"
          >
            <div
              className="h-4 w-4 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-primary"
              aria-hidden="true"
            />
            <p className="text-xs text-muted-foreground">
              Loading conversations…
            </p>
          </div>
        ) : chats.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-3 py-10 text-center">
            <MessageSquare className="size-5 text-muted-foreground/60" aria-hidden="true" />
            <p className="text-xs text-muted-foreground">
              No conversations yet. Start one above.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-sidebar-border/65">
            {chats.map((chat) => {
              const isActive = chat.id === activeChatId;
              const isEditing = editingId === chat.id;
              const harnessLabel =
                HARNESS_CATALOG[chat.defaultHarness]?.label ?? chat.defaultHarness;
              const envLabel = formatSandboxStatusLabel(chat.sandboxStatus);

              return (
                <li key={chat.id} className="py-1 first:pt-0 last:pb-0">
                  <div
                    className={cn(
                      'group relative flex flex-col rounded-xl border px-3 py-2.5 transition-all duration-150',
                      isActive
                        ? 'border-primary/25 bg-card shadow-xs'
                        : 'border-transparent hover:border-border/60 hover:bg-accent/65',
                    )}
                  >
                    {isEditing ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void commitRename(chat.id);
                        }}
                        className="flex items-center gap-1"
                      >
                        <label htmlFor={`rename-${chat.id}`} className="sr-only">
                          Rename chat
                        </label>
                        <input
                          id={`rename-${chat.id}`}
                          autoFocus
                          value={draftTitle}
                          onChange={(e) => setDraftTitle(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') setEditingId(null);
                          }}
                          className="h-7 min-w-0 flex-1 rounded-lg border border-input bg-background px-2 text-xs focus-visible:outline-2 focus-visible:outline-ring"
                        />
                        <button
                          type="submit"
                          aria-label={`Save title for ${chat.title}`}
                          className="inline-flex size-6 items-center justify-center rounded-full text-emerald-600 transition-colors hover:bg-accent dark:text-emerald-400"
                        >
                          <Check className="size-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          aria-label="Cancel rename"
                          onClick={() => setEditingId(null)}
                          className="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent"
                        >
                          <X className="size-3.5" aria-hidden="true" />
                        </button>
                      </form>
                    ) : (
                      <div className="flex items-stretch justify-between gap-1.5">
                        <button
                          type="button"
                          onClick={() => onSelectChat(chat.id)}
                          aria-current={isActive ? 'page' : undefined}
                          className="min-w-0 flex-1 text-left"
                        >
                          <p
                            className={cn(
                              'truncate text-xs leading-snug transition-colors',
                              isActive
                                ? 'font-semibold text-foreground'
                                : 'font-medium text-foreground/90',
                            )}
                          >
                            {chat.title}
                          </p>
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <span
                                  className="inline-flex items-center"
                                  aria-label={`Project environment: ${envLabel}`}
                                >
                                  <span
                                    className={cn(
                                      'inline-block size-1.5 shrink-0 rounded-full',
                                      sandboxDotClass(chat.sandboxStatus),
                                    )}
                                  />
                                </span>
                              </TooltipTrigger>
                              <TooltipContent side="bottom">
                                Project environment: {envLabel}
                              </TooltipContent>
                            </Tooltip>

                            <span className="inline-flex shrink-0 whitespace-nowrap items-center rounded-full border border-border/70 bg-secondary/80 px-2 py-0.5 text-[10px] font-medium text-secondary-foreground">
                              {harnessLabel}
                            </span>

                            {chat.sandboxStatus === 'stopped' && (
                              <span className="inline-flex shrink-0 whitespace-nowrap items-center rounded-full border border-border/60 bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                                Stopped
                              </span>
                            )}

                            {chat.sandboxStatus === 'error' && (
                              <span className="inline-flex shrink-0 whitespace-nowrap items-center rounded-full bg-destructive/12 px-2 py-0.5 text-[10px] font-medium text-destructive">
                                Needs reset
                              </span>
                            )}

                            {chat.activeTurnStatus === 'WAITING_FOR_USER' && (
                              <span className="inline-flex shrink-0 whitespace-nowrap items-center rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                                Needs reply
                              </span>
                            )}
                          </div>
                        </button>

                        <div className="flex shrink-0 flex-col items-end justify-between">
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <button
                                type="button"
                                aria-label={`Actions for ${chat.title}`}
                                onClick={(e) => e.stopPropagation()}
                                className="inline-flex size-6.5 shrink-0 items-center justify-center rounded-full text-muted-foreground opacity-0 transition-all duration-150 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 data-[state=open]:bg-accent data-[state=open]:text-foreground data-[state=open]:opacity-100"
                              >
                                <MoreHorizontal className="size-3.5" aria-hidden="true" />
                              </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent
                              align="end"
                              sideOffset={4}
                              className="w-36"
                              onCloseAutoFocus={(e) => e.preventDefault()}
                            >
                              <DropdownMenuItem
                                onSelect={() => {
                                  startRename(chat);
                                }}
                                className="gap-2 text-xs"
                              >
                                <Pencil className="size-3.5 text-muted-foreground" aria-hidden="true" />
                                <span>Rename</span>
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                onSelect={() => {
                                  setPendingDeleteChat(chat);
                                }}
                                className="gap-2 text-xs text-destructive focus:bg-destructive/12 focus:text-destructive"
                              >
                                <Trash2 className="size-3.5" aria-hidden="true" />
                                <span>Delete</span>
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>

                          <div className="flex h-4 items-center justify-end pr-1">
                            {(chat.activeTurnStatus === 'STARTING_SANDBOX' ||
                              chat.activeTurnStatus === 'RUNNING') ? (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <span
                                    role="status"
                                    aria-label="Working"
                                    className="inline-flex items-center justify-center text-primary"
                                  >
                                    <Loader2
                                      className="size-3.5 animate-spin"
                                      aria-hidden="true"
                                    />
                                  </span>
                                </TooltipTrigger>
                                <TooltipContent side="bottom">
                                  Working…
                                </TooltipContent>
                              </Tooltip>
                            ) : resolvedUnreadIds?.has(chat.id) ? (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <span
                                    role="status"
                                    aria-label="New reply"
                                    className="inline-flex items-center justify-center"
                                  >
                                    <span
                                      className="inline-block size-2 rounded-full bg-primary"
                                      aria-hidden="true"
                                    />
                                  </span>
                                </TooltipTrigger>
                                <TooltipContent side="bottom">
                                  New reply
                                </TooltipContent>
                              </Tooltip>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </nav>

      <ConfirmDialog
        open={pendingDeleteChat !== null}
        title="Delete conversation?"
        description={
          pendingDeleteChat
            ? `This will permanently delete "${pendingDeleteChat.title}" along with its messages and project files.`
            : ''
        }
        confirmLabel="Delete"
        cancelLabel="Cancel"
        destructive
        onCancel={() => setPendingDeleteChat(null)}
        onConfirm={() => {
          if (pendingDeleteChat) {
            const id = pendingDeleteChat.id;
            setPendingDeleteChat(null);
            void onDeleteChat(id);
          }
        }}
      />
    </aside>
  );
}
