import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useChat } from '@ai-sdk/react';
import {
  DefaultChatTransport,
  getToolOrDynamicToolName,
  isToolUIPart,
  type FileUIPart,
  type UIMessage,
} from 'ai';
import {
  HARNESS_CATALOG,
  type AgentQuestionItem,
  type ChatDetailDto,
  type HarnessId,
  type SandboxDto,
  type TurnDto,
  type TurnUsage,
} from '@agent-workspace/shared';
import {
  AlertCircle,
  Clock,
  Coins,
  FileText,
  FolderSearch,
  Globe,
  MessageCircleQuestion,
  Paperclip,
  PenLine,
  Sparkles,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import {
  Conversation,
  ConversationContent,
  ConversationEmptyState,
  ConversationScrollButton,
} from '@/components/ai-elements/conversation';
import {
  Message,
  MessageContent,
  MessageResponse,
} from '@/components/ai-elements/message';
import {
  PromptInput,
  PromptInputActionAddAttachments,
  PromptInputActionMenu,
  PromptInputActionMenuContent,
  PromptInputActionMenuTrigger,
  PromptInputBody,
  PromptInputFooter,
  PromptInputHeader,
  PromptInputProvider,
  PromptInputSelect,
  PromptInputSelectContent,
  PromptInputSelectItem,
  PromptInputSelectTrigger,
  PromptInputSelectValue,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
  usePromptInputAttachments,
  usePromptInputController,
  type PromptInputMessage,
} from '@/components/ai-elements/prompt-input';
import {
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
} from '@/components/ai-elements/reasoning';
import { Shimmer } from '@/components/ai-elements/shimmer';
import {
  Tool,
  ToolContent,
  ToolHeader,
  ToolInput,
  ToolOutput,
} from '@/components/ai-elements/tool';
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from '@/components/ui/hover-card';
import { useOptionalChats } from '@/contexts/ChatsContext';
import { apiClient } from '@/lib/api';
import {
  formatCompactTokens,
  formatCostUsd,
  formatDurationMs,
  formatToolDisplay,
  sanitizeUserError,
} from '@/lib/humanize';
import { AgentQuestionCard, type QuestionAnswerMap } from './AgentQuestionCard';

interface ChatPaneProps {
  chat: ChatDetailDto['chat'];
  sandbox: SandboxDto | null;
  activeTurn: TurnDto | null;
  initialMessages: UIMessage[];
  apiConfigured: boolean;
  onTurnStart?: () => void;
  onTurnFinished: () => Promise<void> | void;
  onToolActivity: () => void;
  onHarnessSettingsChange: (harness: HarnessId, model: string) => Promise<void> | void;
}

export interface StarterPromptSuggestion {
  label: string;
  prompt: string;
  interactive?: boolean;
}

export const STARTER_PROMPTS: StarterPromptSuggestion[] = [
  {
    label: 'Landing page with dark mode',
    prompt:
      'Create a sleek landing page with a dark mode toggle, responsive sections, and live preview.',
  },
  {
    label: 'Interactive task tracker',
    prompt:
      'Build an interactive task tracker with status filters, priority badges, and live preview.',
  },
  {
    label: 'Guided app (asks you first)',
    prompt:
      'I want to build a custom web app. Before writing any code, ask me 2 short clarifying questions using askUserQuestions about the visual theme and key features I want, wait for my answers, and then build and run it.',
    interactive: true,
  },
];

interface ExtractedTurnTelemetry {
  activeDurationMs: number | null;
  stopped: boolean;
  usage: TurnUsage | null;
  model: string | null;
}

function parseTurnUsage(raw: unknown): TurnUsage | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  if (
    typeof rec['inputTokens'] !== 'number' ||
    typeof rec['outputTokens'] !== 'number' ||
    typeof rec['costUsd'] !== 'number'
  ) {
    return null;
  }

  return {
    inputTokens: rec['inputTokens'],
    outputTokens: rec['outputTokens'],
    cacheReadTokens:
      typeof rec['cacheReadTokens'] === 'number' ? rec['cacheReadTokens'] : 0,
    cacheWriteTokens:
      typeof rec['cacheWriteTokens'] === 'number' ? rec['cacheWriteTokens'] : 0,
    costUsd: rec['costUsd'],
    contextUsedTokens:
      typeof rec['contextUsedTokens'] === 'number'
        ? rec['contextUsedTokens']
        : undefined,
    contextLimitTokens:
      typeof rec['contextLimitTokens'] === 'number'
        ? rec['contextLimitTokens']
        : undefined,
    byModel: Array.isArray(rec['byModel'])
      ? (rec['byModel'] as TurnUsage['byModel'])
      : undefined,
  };
}

function extractTurnTelemetry(metadata: unknown): ExtractedTurnTelemetry | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const rec = metadata as Record<string, unknown>;
  const activeDurationMs =
    typeof rec['activeDurationMs'] === 'number' ? rec['activeDurationMs'] : null;
  const stopped = rec['stopped'] === true;
  const usage = parseTurnUsage(rec['usage']);
  const model = typeof rec['model'] === 'string' ? rec['model'] : null;

  if (activeDurationMs === null && !stopped && usage === null) return null;
  return { activeDurationMs, stopped, usage, model };
}

function formatShortModelName(modelId: string): string {
  return modelId.replace(/^anthropic\//i, '').replace(/^claude-/i, '');
}

function AttachmentPreviewStrip() {
  const { files, remove } = usePromptInputAttachments();
  if (files.length === 0) return null;

  return (
    <PromptInputHeader className="flex flex-wrap gap-1.5 px-3 pt-2.5">
      {files.map((file) => {
        const isImage = file.mediaType?.startsWith('image/');
        return (
          <div
            key={file.id}
            className="flex items-center gap-1.5 rounded-full border border-border bg-secondary/80 px-2.5 py-1 text-xs"
          >
            {isImage && file.url ? (
              <img
                src={file.url}
                alt={file.filename ?? 'Image attachment'}
                className="size-4 rounded-full object-cover"
              />
            ) : (
              <Paperclip className="size-3.5 text-muted-foreground" aria-hidden="true" />
            )}
            <span className="max-w-40 truncate text-foreground">
              {file.filename ?? 'attachment'}
            </span>
            <button
              type="button"
              aria-label={`Remove ${file.filename ?? 'attachment'}`}
              onClick={() => remove(file.id)}
              className="inline-flex size-4 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </PromptInputHeader>
  );
}

function FileAttachmentPart({ part }: { part: FileUIPart }) {
  const isImage = part.mediaType?.startsWith('image/');
  if (isImage && part.url) {
    return (
      <figure className="overflow-hidden rounded-xl border border-border bg-card">
        <img
          src={part.url}
          alt={part.filename ?? 'Attached image'}
          className="max-h-60 max-w-xs object-contain"
        />
        {part.filename && (
          <figcaption className="border-t border-border px-2.5 py-1 font-mono text-[11px] text-muted-foreground">
            {part.filename}
          </figcaption>
        )}
      </figure>
    );
  }

  return (
    <div className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-xs">
      <Paperclip className="size-3.5 text-muted-foreground" aria-hidden="true" />
      <span className="font-medium">{part.filename ?? 'Attachment'}</span>
    </div>
  );
}

function getToolKindIcon(kind: 'read' | 'write' | 'run' | 'search' | 'web' | 'other') {
  switch (kind) {
    case 'read':
      return <FileText className="size-3 text-sky-600 dark:text-sky-400" />;
    case 'write':
      return <PenLine className="size-3 text-violet-600 dark:text-violet-400" />;
    case 'run':
      return <Terminal className="size-3 text-amber-600 dark:text-amber-400" />;
    case 'search':
      return <FolderSearch className="size-3 text-emerald-600 dark:text-emerald-400" />;
    case 'web':
      return <Globe className="size-3 text-indigo-600 dark:text-indigo-400" />;
    default:
      return <Sparkles className="size-3 text-primary" />;
  }
}

export function TurnUsageBreakdownCard({
  usage,
  fallbackModel,
}: {
  usage: TurnUsage;
  fallbackModel?: string | null;
}) {
  const totalTokens =
    usage.inputTokens +
    usage.cacheReadTokens +
    usage.cacheWriteTokens +
    usage.outputTokens;
  const contextUsed = usage.contextUsedTokens ?? totalTokens;
  const contextLimit = usage.contextLimitTokens ?? 200_000;
  const contextPct =
    contextLimit > 0 ? Math.min(100, Math.round((contextUsed / contextLimit) * 100)) : 0;
  const modelRows =
    usage.byModel && usage.byModel.length > 0
      ? usage.byModel
      : [
          {
            model: fallbackModel ?? 'assistant',
            inputTokens: usage.inputTokens,
            cacheWriteTokens: usage.cacheWriteTokens,
            cacheReadTokens: usage.cacheReadTokens,
            outputTokens: usage.outputTokens,
            costUsd: usage.costUsd,
          },
        ];

  return (
    <div className="space-y-2.5 text-xs">
      <div className="flex items-center justify-between">
        <span className="font-semibold text-foreground">Usage for this reply</span>
        <span className="font-mono text-[11px] font-medium tabular-nums text-muted-foreground">
          {formatCostUsd(usage.costUsd)}
        </span>
      </div>

      <table className="w-full border-collapse text-[11px] tabular-nums">
        <thead>
          <tr className="border-b border-border/70 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
            <th className="py-1 pr-2 text-left font-medium">Model</th>
            <th className="py-1 px-1.5 text-right font-medium">In</th>
            <th className="py-1 px-1.5 text-right font-medium">Cache R/W</th>
            <th className="py-1 px-1.5 text-right font-medium">Out</th>
            <th className="py-1 pl-1.5 text-right font-medium">$</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border/50">
          {modelRows.map((row) => (
            <tr key={row.model}>
              <td className="py-1 pr-2 font-mono text-[11px] text-foreground">
                {formatShortModelName(row.model)}
              </td>
              <td className="py-1 px-1.5 text-right text-muted-foreground">
                {formatCompactTokens(row.inputTokens)}
              </td>
              <td className="py-1 px-1.5 text-right text-muted-foreground">
                {formatCompactTokens(row.cacheReadTokens)} /{' '}
                {formatCompactTokens(row.cacheWriteTokens)}
              </td>
              <td className="py-1 px-1.5 text-right text-muted-foreground">
                {formatCompactTokens(row.outputTokens)}
              </td>
              <td className="py-1 pl-1.5 text-right font-medium text-foreground">
                {formatCostUsd(row.costUsd).replace(/^\$/, '')}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="space-y-1 border-t border-border/60 pt-2">
        <div className="flex items-center justify-between text-[11px] tabular-nums">
          <span className="text-muted-foreground">Context used</span>
          <span className="font-medium text-foreground">
            {formatCompactTokens(contextUsed)} / {formatCompactTokens(contextLimit)}
          </span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-primary/75 transition-all"
            style={{ width: `${contextPct}%` }}
          />
        </div>
      </div>
    </div>
  );
}

function TurnTelemetryBadge({ telemetry }: { telemetry: ExtractedTurnTelemetry }) {
  if (!telemetry.stopped && telemetry.activeDurationMs === null && !telemetry.usage) {
    return null;
  }

  const totalTokens = telemetry.usage
    ? telemetry.usage.inputTokens +
      telemetry.usage.cacheReadTokens +
      telemetry.usage.cacheWriteTokens +
      telemetry.usage.outputTokens
    : 0;

  return (
    <div className="mt-1 flex flex-wrap items-center gap-1.5">
      {telemetry.stopped && (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-200">
          <Square className="size-2.5 shrink-0 fill-current" aria-hidden="true" />
          <span>Stopped by user</span>
        </span>
      )}
      {telemetry.activeDurationMs !== null && (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-muted/40 px-2.5 py-0.5 text-[11px] text-muted-foreground">
          <Clock className="size-3 shrink-0" aria-hidden="true" />
          <span>Worked for {formatDurationMs(telemetry.activeDurationMs)}</span>
        </span>
      )}
      {telemetry.usage && (
        <HoverCard openDelay={150} closeDelay={100}>
          <HoverCardTrigger asChild>
            <button
              type="button"
              aria-label="Token and cost usage breakdown"
              className="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-muted/40 px-2.5 py-0.5 text-[11px] tabular-nums text-muted-foreground transition-colors hover:border-border hover:bg-muted/70 hover:text-foreground"
            >
              <Coins className="size-3 shrink-0" aria-hidden="true" />
              <span>
                {formatCompactTokens(totalTokens)} tokens · {formatCostUsd(telemetry.usage.costUsd)}
              </span>
            </button>
          </HoverCardTrigger>
          <HoverCardContent align="start" className="w-80 p-3.5">
            <TurnUsageBreakdownCard
              usage={telemetry.usage}
              fallbackModel={telemetry.model}
            />
          </HoverCardContent>
        </HoverCard>
      )}
    </div>
  );
}

interface MessageRowProps {
  message: UIMessage;
  isStreamingAssistant: boolean;
  isBusy: boolean;
  onAnswerQuestion: (
    toolCallId: string,
    answers: QuestionAnswerMap,
  ) => Promise<void>;
}

const MemoizedMessageRow = memo(
  ({
    message,
    isStreamingAssistant,
    isBusy,
    onAnswerQuestion,
  }: MessageRowProps) => {
    const telemetry =
      message.role === 'assistant' && !isStreamingAssistant
        ? extractTurnTelemetry(message.metadata)
        : null;
    const hasRenderableParts = message.parts.some(
      (part) =>
        (part.type === 'text' && part.text.length > 0) ||
        (part.type === 'reasoning' && part.text.length > 0) ||
        part.type === 'file' ||
        isToolUIPart(part),
    );

    return (
      <Message from={message.role}>
        <MessageContent>
          {message.parts.map((part, partIdx) => {
            const partKey = `${message.id}-part-${partIdx}`;

            if (part.type === 'text') {
              return (
                <MessageResponse key={partKey} isAnimating={isStreamingAssistant}>
                  {part.text}
                </MessageResponse>
              );
            }

            if (part.type === 'reasoning') {
              return (
                <Reasoning
                  key={partKey}
                  isStreaming={isStreamingAssistant && part.state === 'streaming'}
                >
                  <ReasoningTrigger />
                  <ReasoningContent>{part.text}</ReasoningContent>
                </Reasoning>
              );
            }

            if (part.type === 'file') {
              return <FileAttachmentPart key={partKey} part={part} />;
            }

            if (isToolUIPart(part)) {
              const toolName = getToolOrDynamicToolName(part);

              if (toolName === 'askUserQuestions') {
                const parsedInput = (part.input ?? {}) as {
                  questions?: AgentQuestionItem[];
                  allowPartialAnswers?: boolean;
                };
                if (
                  Array.isArray(parsedInput.questions) &&
                  parsedInput.questions.length > 0
                ) {
                  return (
                    <AgentQuestionCard
                      key={part.toolCallId}
                      toolCallId={part.toolCallId}
                      questions={parsedInput.questions}
                      allowPartialAnswers={parsedInput.allowPartialAnswers}
                      existingOutput={
                        part.state === 'output-available' ? part.output : undefined
                      }
                      disabled={isBusy}
                      onSubmit={onAnswerQuestion}
                    />
                  );
                }
              }

              const display = formatToolDisplay(toolName, part.input, part.state);

              return (
                <Tool
                  key={part.toolCallId}
                  defaultOpen={part.state === 'output-error'}
                >
                  {part.type === 'dynamic-tool' ? (
                    <ToolHeader
                      type={part.type}
                      toolName={part.toolName}
                      title={display.title}
                      subtitle={display.subtitle}
                      icon={getToolKindIcon(display.kind)}
                      state={part.state}
                      isTurnActive={isStreamingAssistant}
                    />
                  ) : (
                    <ToolHeader
                      type={part.type}
                      title={display.title}
                      subtitle={display.subtitle}
                      icon={getToolKindIcon(display.kind)}
                      state={part.state}
                      isTurnActive={isStreamingAssistant}
                    />
                  )}
                  <ToolContent>
                    <ToolInput input={part.input} />
                    <ToolOutput
                      output={part.output}
                      errorText={part.errorText}
                    />
                  </ToolContent>
                </Tool>
              );
            }

            return null;
          })}

          {!hasRenderableParts && telemetry?.stopped && (
            <p className="text-xs text-muted-foreground">
              Response stopped by user.
            </p>
          )}

          {telemetry && <TurnTelemetryBadge telemetry={telemetry} />}
        </MessageContent>
      </Message>
    );
  },
  (prev, next) =>
    prev.message === next.message &&
    prev.isStreamingAssistant === next.isStreamingAssistant &&
    prev.isBusy === next.isBusy,
);

MemoizedMessageRow.displayName = 'MemoizedMessageRow';

export function ChatPane(props: ChatPaneProps) {
  return (
    <PromptInputProvider>
      <ChatPaneInner {...props} />
    </PromptInputProvider>
  );
}

function ChatPaneInner({
  chat,
  sandbox,
  activeTurn,
  initialMessages,
  apiConfigured,
  onTurnStart,
  onTurnFinished,
  onToolActivity,
  onHarnessSettingsChange,
}: ChatPaneProps) {
  const chatsCtx = useOptionalChats();
  const promptController = usePromptInputController();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [harness, setHarness] = useState<HarnessId>(chat.defaultHarness);
  const [model, setModel] = useState<string>(chat.defaultModel);
  const [stopping, setStopping] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const stoppingRef = useRef(false);
  const pendingRollbackRef = useRef<UIMessage[] | null>(null);
  const messagesRef = useRef<UIMessage[]>(initialMessages);
  const latestSelectionRef = useRef<{ harness: HarnessId; model: string }>({
    harness: chat.defaultHarness,
    model: chat.defaultModel,
  });

  const onTurnStartRef = useRef(onTurnStart);
  onTurnStartRef.current = onTurnStart;
  const onTurnFinishedRef = useRef(onTurnFinished);
  onTurnFinishedRef.current = onTurnFinished;
  const onToolActivityRef = useRef(onToolActivity);
  onToolActivityRef.current = onToolActivity;

  // Reset local harness/model only when navigating to a different conversation.
  useEffect(() => {
    setHarness(chat.defaultHarness);
    setModel(chat.defaultModel);
    promptController.textInput.clear();
    latestSelectionRef.current = {
      harness: chat.defaultHarness,
      model: chat.defaultModel,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.id]);

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: '/api/chats',
        prepareSendMessagesRequest: ({ id, messages, body }) => ({
          api: `/api/chats/${id}/messages`,
          body: {
            harness: latestSelectionRef.current.harness,
            model: latestSelectionRef.current.model,
            ...body,
            id,
            messages,
          },
        }),
        prepareReconnectToStreamRequest: ({ id }) => ({
          api: `/api/chats/${id}/stream`,
        }),
      }),
    [],
  );

  const shouldResume =
    activeTurn?.status === 'RUNNING' || activeTurn?.status === 'STARTING_SANDBOX';

  const {
    messages,
    setMessages,
    status,
    error,
    sendMessage,
    stop,
    addToolOutput,
    clearError,
  } = useChat({
    id: chat.id,
    messages: initialMessages,
    transport,
    resume: shouldResume,
    onToolCall: () => {
      pendingRollbackRef.current = null;
      onToolActivityRef.current();
    },
    onFinish: () => {
      pendingRollbackRef.current = null;
      if (!stoppingRef.current) {
        void onTurnFinishedRef.current();
      }
    },
    onError: () => {
      const rollbackSnapshot = pendingRollbackRef.current;
      pendingRollbackRef.current = null;
      const latestMessages = messagesRef.current;
      const last = latestMessages[latestMessages.length - 1];
      if (
        rollbackSnapshot &&
        latestMessages.length === rollbackSnapshot.length + 1 &&
        last?.role === 'user'
      ) {
        setMessages(rollbackSnapshot);
      }
      if (!stoppingRef.current) {
        void onTurnFinishedRef.current();
      }
    },
  });

  messagesRef.current = messages;

  const isBusy = status === 'submitted' || status === 'streaming';
  const lastSyncedInitialRef = useRef<UIMessage[]>(initialMessages);
  useEffect(() => {
    if (isBusy || submittingRef.current) return;
    if (initialMessages !== lastSyncedInitialRef.current) {
      lastSyncedInitialRef.current = initialMessages;
      setMessages(initialMessages);
    }
  }, [initialMessages, isBusy, setMessages]);

  const completedToolCount = useMemo(() => {
    let count = 0;
    for (const msg of messages) {
      for (const part of msg.parts) {
        if (isToolUIPart(part) && part.state === 'output-available') {
          count += 1;
        }
      }
    }
    return count;
  }, [messages]);

  const prevToolCountRef = useRef(completedToolCount);
  useEffect(() => {
    if (completedToolCount > prevToolCountRef.current) {
      prevToolCountRef.current = completedToolCount;
      onToolActivityRef.current();
    } else {
      prevToolCountRef.current = completedToolCount;
    }
  }, [completedToolCount]);

  const isServerTurnRunning =
    activeTurn?.status === 'RUNNING' || activeTurn?.status === 'STARTING_SANDBOX';
  const canStopTurn = isBusy || isServerTurnRunning;
  const harnessMeta = HARNESS_CATALOG[harness];

  const handleHarnessChange = (nextHarnessValue: string) => {
    if (nextHarnessValue !== 'claude-code' && nextHarnessValue !== 'opencode') return;
    const nextHarness: HarnessId = nextHarnessValue;
    const nextModel = HARNESS_CATALOG[nextHarness].models[0]?.id ?? model;
    latestSelectionRef.current = { harness: nextHarness, model: nextModel };
    setHarness(nextHarness);
    setModel(nextModel);
    void onHarnessSettingsChange(nextHarness, nextModel);
  };

  const handleModelChange = (nextModel: string) => {
    latestSelectionRef.current = { harness: latestSelectionRef.current.harness, model: nextModel };
    setModel(nextModel);
    void onHarnessSettingsChange(latestSelectionRef.current.harness, nextModel);
  };

  const handleSubmit = async (message: PromptInputMessage) => {
    if (canStopTurn || stopping || submittingRef.current) return;
    const trimmed = message.text.trim();
    if (!trimmed && message.files.length === 0) return;

    submittingRef.current = true;
    setComposerError(null);
    if (error) clearError();
    pendingRollbackRef.current = messagesRef.current;
    chatsCtx?.notifyTurnStarted(chat.id);
    onTurnStartRef.current?.();

    try {
      await sendMessage(
        trimmed
          ? { text: trimmed, files: message.files }
          : { files: message.files },
        { body: { ...latestSelectionRef.current } },
      );
    } catch {
      const snapshot = pendingRollbackRef.current;
      pendingRollbackRef.current = null;
      if (snapshot) setMessages(snapshot);
    } finally {
      submittingRef.current = false;
    }
  };

  const handleSelectStarterPrompt = (promptText: string) => {
    if (!apiConfigured || canStopTurn || stopping || submittingRef.current) return;
    setComposerError(null);
    if (error) clearError();
    promptController.textInput.setInput(promptText);
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        const end = el.value.length;
        el.setSelectionRange(end, end);
      });
    }
  };

  const handleStop = async () => {
    if (stoppingRef.current || stopping) return;
    stoppingRef.current = true;
    setStopping(true);
    pendingRollbackRef.current = null;
    try {
      await Promise.allSettled([Promise.resolve(stop()), apiClient.stopTurn(chat.id)]);
      await onTurnFinishedRef.current();
    } finally {
      stoppingRef.current = false;
      setStopping(false);
    }
  };

  const handleAnswerQuestion = async (
    toolCallId: string,
    answers: QuestionAnswerMap,
  ) => {
    setComposerError(null);
    await addToolOutput({
      tool: 'askUserQuestions',
      toolCallId,
      output: {
        action: 'answered',
        answers,
      },
    });
    chatsCtx?.notifyTurnStarted(chat.id);
    onTurnStartRef.current?.();
    await sendMessage(undefined, { body: { ...latestSelectionRef.current } });
  };

  const lastMessage = messages[messages.length - 1];
  const hasVisibleAssistantOutput =
    lastMessage?.role === 'assistant' &&
    lastMessage.parts.some(
      (p) =>
        (p.type === 'text' && p.text.length > 0) ||
        (p.type === 'reasoning' && p.text.length > 0) ||
        isToolUIPart(p),
    );
  const showPendingThinkingRow =
    (isBusy || isServerTurnRunning) &&
    (lastMessage?.role !== 'assistant' || !hasVisibleAssistantOutput);

  const rawErrorText = composerError ?? error?.message ?? null;
  const friendlyError = rawErrorText ? sanitizeUserError(rawErrorText) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <Conversation className="scroller min-h-0 flex-1">
        <ConversationContent className="mx-auto w-full max-w-3xl gap-6 px-5 pt-6 pb-12">
          {messages.length === 0 && !showPendingThinkingRow ? (
            <div className="flex flex-col items-center py-12">
              <ConversationEmptyState
                icon={
                  <div className="flex size-12 items-center justify-center rounded-2xl border border-primary/20 bg-primary/10 text-primary shadow-xs">
                    <Sparkles className="size-5" aria-hidden="true" />
                  </div>
                }
                title="What would you like to build?"
                description="Describe an app, design change, or task in plain language. Your changes will appear live on the right."
                className="py-6"
              />
              {apiConfigured && (
                <div className="mt-2 flex max-w-lg flex-wrap justify-center gap-2">
                  {STARTER_PROMPTS.map((suggestion) => (
                    <button
                      key={suggestion.label}
                      type="button"
                      title={suggestion.prompt}
                      onClick={() => handleSelectStarterPrompt(suggestion.prompt)}
                      className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3.5 py-1.5 text-xs font-medium text-foreground/85 shadow-xs transition-all hover:border-primary/40 hover:bg-accent hover:text-foreground"
                    >
                      {suggestion.interactive && (
                        <MessageCircleQuestion
                          className="size-3.5 shrink-0 text-primary"
                          aria-hidden="true"
                        />
                      )}
                      <span>{suggestion.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            messages.map((message, index) => {
              const isLastMessage = index === messages.length - 1;
              const isStreamingAssistant =
                isLastMessage &&
                message.role === 'assistant' &&
                status === 'streaming';

              return (
                <MemoizedMessageRow
                  key={message.id}
                  message={message}
                  isStreamingAssistant={isStreamingAssistant}
                  isBusy={isBusy}
                  onAnswerQuestion={handleAnswerQuestion}
                />
              );
            })
          )}

          {showPendingThinkingRow && (
            <Message from="assistant">
              <MessageContent>
                <div className="inline-flex items-center gap-2 py-1 text-sm text-muted-foreground">
                  <Sparkles className="size-3.5 animate-pulse text-primary" aria-hidden="true" />
                  <Shimmer duration={1.4}>
                    {stopping
                      ? 'Stopping current run…'
                      : sandbox?.status !== 'ready' ||
                          activeTurn?.status === 'STARTING_SANDBOX'
                        ? 'Preparing your workspace…'
                        : 'Thinking…'}
                  </Shimmer>
                </div>
              </MessageContent>
            </Message>
          )}
        </ConversationContent>

        <ConversationScrollButton />
      </Conversation>

      <div className="mx-auto w-full max-w-3xl px-5">
        {friendlyError && (
          <div
            role="alert"
            className="mb-2.5 flex items-center justify-between gap-2 rounded-xl border border-destructive/25 bg-destructive/10 px-3.5 py-2 text-xs text-destructive"
          >
            <div className="flex items-center gap-2">
              <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
              <span>{friendlyError}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setComposerError(null);
                clearError();
              }}
              className="rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors hover:bg-destructive/15"
            >
              Dismiss
            </button>
          </div>
        )}

        {activeTurn?.status === 'WAITING_FOR_USER' && !isBusy && (
          <div className="mb-2.5 flex items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-800 dark:text-amber-200">
            <span>Waiting for your answer above to continue.</span>
            <button
              type="button"
              disabled={stopping}
              onClick={() => {
                void handleStop();
              }}
              className="inline-flex items-center gap-1 rounded-full border border-amber-500/35 px-2.5 py-0.5 text-[11px] font-medium transition-colors hover:bg-amber-500/15"
            >
              <Square className="size-3" aria-hidden="true" />
              <span>Stop</span>
            </button>
          </div>
        )}
      </div>

      <div className="bg-background px-5 pt-1 pb-4">
        <div className="mx-auto w-full max-w-3xl">
          <PromptInput
            multiple
            globalDrop
            maxFiles={8}
            maxFileSize={10 * 1024 * 1024}
            onError={(err) => setComposerError(err.message)}
            onSubmit={handleSubmit}
          >
            <AttachmentPreviewStrip />

            <PromptInputBody>
              <PromptInputTextarea
                ref={textareaRef}
                disabled={!apiConfigured || canStopTurn || stopping}
                placeholder={
                  !apiConfigured
                    ? 'Assistant service needs an API key before starting…'
                    : stopping
                      ? 'Stopping current run…'
                      : canStopTurn
                        ? 'Working on your request — click Stop anytime…'
                        : 'Ask me to build, update, or explain anything…'
                }
              />
            </PromptInputBody>

            <PromptInputFooter className="border-t border-border/50 bg-muted/20 px-2.5 py-2">
              <PromptInputTools>
                <PromptInputActionMenu>
                  <PromptInputActionMenuTrigger
                    tooltip="Attach files"
                    disabled={canStopTurn || stopping}
                    className="rounded-full"
                  />
                  <PromptInputActionMenuContent>
                    <PromptInputActionAddAttachments label="Attach image or file" />
                  </PromptInputActionMenuContent>
                </PromptInputActionMenu>

                <PromptInputSelect
                  value={harness}
                  onValueChange={handleHarnessChange}
                  disabled={canStopTurn || stopping}
                >
                  <PromptInputSelectTrigger className="h-7 w-auto max-w-[138px] rounded-full px-2.5 text-xs">
                    <PromptInputSelectValue />
                  </PromptInputSelectTrigger>
                  <PromptInputSelectContent>
                    {Object.values(HARNESS_CATALOG).map((entry) => (
                      <PromptInputSelectItem key={entry.id} value={entry.id}>
                        {entry.label}
                      </PromptInputSelectItem>
                    ))}
                  </PromptInputSelectContent>
                </PromptInputSelect>

                <PromptInputSelect
                  value={model}
                  onValueChange={handleModelChange}
                  disabled={canStopTurn || stopping}
                >
                  <PromptInputSelectTrigger className="h-7 w-auto max-w-[165px] rounded-full px-2.5 text-xs">
                    <PromptInputSelectValue />
                  </PromptInputSelectTrigger>
                  <PromptInputSelectContent>
                    {harnessMeta.models.map((item) => (
                      <PromptInputSelectItem key={item.id} value={item.id}>
                        {item.label}
                      </PromptInputSelectItem>
                    ))}
                  </PromptInputSelectContent>
                </PromptInputSelect>
              </PromptInputTools>

              <PromptInputSubmit
                status={
                  stopping
                    ? 'submitted'
                    : canStopTurn
                      ? 'streaming'
                      : status === 'error'
                        ? 'ready'
                        : status
                }
                onStop={
                  canStopTurn
                    ? () => {
                        void handleStop();
                      }
                    : undefined
                }
                disabled={stopping || (!apiConfigured && !canStopTurn)}
              />
            </PromptInputFooter>
          </PromptInput>
        </div>
      </div>
    </div>
  );
}
