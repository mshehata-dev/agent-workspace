import type { HarnessId } from './harnesses.js';

export const SANDBOX_STATUSES = [
  'idle',
  'warm',
  'creating',
  'ready',
  'stopping',
  'stopped',
  'error',
] as const;
export type SandboxStatus = (typeof SANDBOX_STATUSES)[number];

export const TURN_STATUSES = [
  'STARTING_SANDBOX',
  'RUNNING',
  'WAITING_FOR_USER',
  'COMPLETED',
  'STOPPED',
  'FAILED',
] as const;
export type TurnStatus = (typeof TURN_STATUSES)[number];

export interface TurnModelUsage {
  model: string;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface TurnUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  contextUsedTokens?: number;
  contextLimitTokens?: number;
  byModel?: TurnModelUsage[];
}

export interface AgentQuestionOption {
  id: string;
  label: string;
  description?: string;
  preview?: string;
}

export interface AgentQuestionItem {
  id: string;
  question: string;
  header?: string;
  options?: AgentQuestionOption[];
  allowMultiple?: boolean;
  allowFreeForm?: boolean | { secret: boolean };
}

export interface PendingAgentQuestion {
  toolCallId: string;
  turnId: string;
  allowPartialAnswers: boolean;
  questions: AgentQuestionItem[];
}

export interface WorkspaceFileNode {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size?: number;
  children?: WorkspaceFileNode[];
}

export interface WorkspaceFileContentDto {
  path: string;
  content: string;
  size: number;
  isBinary: boolean;
}

export interface ChatSummaryDto {
  id: string;
  title: string;
  defaultHarness: HarnessId;
  defaultModel: string;
  sandboxStatus: SandboxStatus | null;
  previewPort: number | null;
  activeTurnId: string | null;
  activeStreamId: string | null;
  activeTurnStatus: TurnStatus | null;
  totalCostUsd?: number;
  createdAt: string;
  updatedAt: string;
}

export interface SandboxDto {
  id: string;
  chatId: string;
  containerId: string | null;
  status: SandboxStatus;
  errorMessage: string | null;
  agentSessionId: string | null;
  previewPort: number | null;
  lastActiveAt: string;
  snapshotKey: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TurnDto {
  id: string;
  chatId: string;
  harness: HarnessId;
  model: string;
  status: TurnStatus;
  activeStreamId: string | null;
  pendingQuestion: PendingAgentQuestion | null;
  errorMessage: string | null;
  startedAt: string;
  pausedAt: string | null;
  endedAt: string | null;
  pausedDurationMs: number;
  activeDurationMs: number | null;
  usage: TurnUsage | null;
}

export type MessageRole = 'user' | 'assistant' | 'system';

export interface MessageDto {
  id: string;
  chatId: string;
  turnId: string | null;
  role: MessageRole;
  parts: unknown[];
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export type PreviewMode = 'live' | 'static' | 'none';

export interface PreviewStatusDto {
  mode: PreviewMode;
  entryFile: string | null;
}

export interface ChatDetailDto {
  chat: ChatSummaryDto;
  sandbox: SandboxDto | null;
  activeTurn: TurnDto | null;
  messages: MessageDto[];
}
