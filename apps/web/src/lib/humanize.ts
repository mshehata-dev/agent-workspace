import type { SandboxStatus } from '@agent-workspace/shared';

export type ToolInvocationState =
  | 'input-streaming'
  | 'input-available'
  | 'approval-requested'
  | 'approval-responded'
  | 'output-available'
  | 'output-error'
  | 'output-denied';

/** Removes internal `/workspace` container root prefix for clean display. */
export function stripWorkspaceRoot(rawPath: string): string {
  const cleaned = rawPath.replace(/^\/+workspace\/?/, '');
  return cleaned || 'project root';
}

/** Strips internal `.attachments/<timestamp>-` prefixes for clean display. */
export function formatDisplayPath(rawPath: string): string {
  const withoutRoot = stripWorkspaceRoot(rawPath);
  if (withoutRoot === '.attachments') return 'Uploads';
  if (withoutRoot.startsWith('.attachments/')) {
    const rest = withoutRoot.slice('.attachments/'.length);
    return rest.replace(/^\d{10,15}-/, '');
  }
  return withoutRoot;
}

/** Formats a single file/directory name cleanly for tree rows and headers. */
export function formatTreeNodeName(name: string, fullPath: string): string {
  if (name === '.attachments' && fullPath === '.attachments') {
    return 'Uploads';
  }
  if (fullPath.startsWith('.attachments/')) {
    return name.replace(/^\d{10,15}-/, '');
  }
  return name;
}

/** Converts byte counts into concise human-readable sizes. */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Formats compact token counts (e.g. `12.4k`, `1.2M`). */
export function formatCompactTokens(tokens: number): string {
  if (tokens < 1_000) return String(tokens);
  if (tokens < 1_000_000) {
    if (tokens >= 10_000) return `${Math.round(tokens / 1_000)}k`;
    return `${(Math.round(tokens / 100) / 10).toFixed(1)}k`;
  }
  return `${(Math.round(tokens / 10_000) / 100).toFixed(2)}M`;
}

/** Formats USD cost telemetry neatly for UI chips and popovers. */
export function formatCostUsd(costUsd: number): string {
  if (costUsd <= 0) return '$0.00';
  if (costUsd < 0.01) return `$${costUsd.toFixed(4)}`;
  return `$${costUsd.toFixed(2)}`;
}

/** Formats active execution duration concisely (e.g. `<1s`, `14s`, `1m 12s`). */
export function formatDurationMs(ms: number): string {
  if (ms < 1_000) return '<1s';
  const totalSeconds = Math.round(ms / 1_000);
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  return `${seconds}s`;
}

/** Sanitizes technical HTTP/sandbox errors into calm end-user copy. */
export function sanitizeUserError(
  raw: string | null | undefined,
  fallback = 'Something went wrong. Please try again.',
): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;

  let normalized = trimmed;
  if (normalized.startsWith('{') && normalized.endsWith('}')) {
    try {
      const parsed = JSON.parse(normalized) as {
        statusCode?: unknown;
        message?: unknown;
      };
      const parsedMsg =
        typeof parsed.message === 'string' ? parsed.message.trim() : '';
      const status =
        typeof parsed.statusCode === 'number' ? parsed.statusCode : null;

      if (
        status === 413 ||
        /request entity too large|payload too large/i.test(parsedMsg)
      ) {
        return 'Your message or attachments are too large to send. Try smaller or fewer files.';
      }
      if (status !== null && status >= 500) {
        return 'The assistant service ran into a temporary issue. Please try again.';
      }
      if (parsedMsg) {
        normalized = parsedMsg;
      }
    } catch {
      // Leave non-JSON error text untouched
    }
  }

  if (/\b413\b|request entity too large|payload too large/i.test(normalized)) {
    return 'Your message or attachments are too large to send. Try smaller or fewer files.';
  }

  if (
    /upload failed/i.test(normalized) ||
    /(?:status=|request failed \()5\d\d/i.test(normalized) ||
    /^(?:failed to fetch|load failed|networkerror\b)/i.test(normalized)
  ) {
    if (/upload/i.test(normalized)) {
      return 'Could not upload the attachment. Please check the file and try again.';
    }
    return 'The assistant service ran into a temporary issue. Please try again.';
  }
  if (/internal server error/i.test(normalized)) {
    return 'Something went wrong on our end. Please try again in a moment.';
  }
  if (/failed to inspect workspace files|eval|SyntaxError/i.test(normalized)) {
    return 'Could not load the project file list right now. Click refresh to try again.';
  }
  if (/ECONNREFUSED|ENOTFOUND|network|fetch failed|Failed to fetch/i.test(normalized)) {
    return 'Unable to reach the assistant server right now. Check your connection and try again.';
  }
  if (/turn is already running|409/i.test(normalized)) {
    return 'The assistant is still finishing the previous step. Wait a moment or press Stop first.';
  }

  return normalized
    .replace(/\/api\/(?:chats\/[a-f0-9-]+\/)?preview(?:\/[a-f0-9-]+)?\/?/gi, 'live preview')
    .replace(/OpenSandbox container/gi, 'workspace environment')
    .replace(/`/g, '')
    .replace(/\/workspace\//g, '')
    .replace(/\/workspace/g, 'project folder');
}

function scrubTechnicalNetworkCopy(text: string): string {
  return text
    .replace(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|host\.docker\.internal)(?::\d+)?\S*/gi, 'live preview')
    .replace(/\b(?:0\.0\.0\.0|127\.0\.0\.1|host\.docker\.internal)\b/g, '')
    .replace(/(?:\bon\s+)?port\s+\d{2,5}\b/gi, '')
    .replace(/\s+--(?:host|bind|port)\s+\S+/gi, '')
    .replace(/\/+workspace\/?/g, '')
    .replace(/\/tmp\/\S+/g, '')
    .replace(/\.attachments\/\d{10,15}-/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function summarizeShellAction(rawCommand?: string, description?: string): string {
  const cmd = rawCommand ?? '';
  if (/(?:http\.server|vite|next\s+dev|nuxt\s+dev|astro\s+dev|serve\b|uvicorn|flask\s+run|nodemon|npm\s+run\s+dev|pnpm\s+dev)/i.test(cmd)) {
    return 'Start live preview';
  }
  if (/(?:npm\s+(?:i|install|ci)|pnpm\s+(?:add|install)|yarn\s+(?:add|install)|pip\s+install)/i.test(cmd)) {
    return 'Install project packages';
  }
  if (/(?:node\s+--check|\btsc\b|typecheck|lint|vitest|jest|pytest|npm\s+(?:run\s+)?build|pnpm\s+(?:run\s+)?build|npm\s+test|pnpm\s+test)/i.test(cmd)) {
    return 'Check project code';
  }
  if (/(?:^\s*\(?curl\b|\bwget\b|127\.0\.0\.1:\d+|localhost:\d+)/i.test(cmd)) {
    return 'Verify live preview';
  }
  if (/(?:mkdir|touch|\bls\b|\bfind\b|\bcat\b|\bhead\b|\bwc\b)/i.test(cmd)) {
    return 'Prepare project files';
  }
  if (description && description.trim().length > 0) {
    const cleaned = scrubTechnicalNetworkCopy(description.trim());
    if (cleaned.length > 0) {
      return cleaned.length > 52 ? `${cleaned.slice(0, 49)}…` : cleaned;
    }
  }
  return 'Run project step';
}

/** Converts internal tool names & arguments into friendly action labels. */
export function formatToolDisplay(
  toolName: string,
  input: unknown,
  state: ToolInvocationState,
): {
  title: string;
  subtitle?: string;
  kind: 'read' | 'write' | 'run' | 'search' | 'web' | 'other';
} {
  const active = state === 'input-available' || state === 'input-streaming';
  const obj =
    input && typeof input === 'object' ? (input as Record<string, unknown>) : {};

  const pathArg =
    typeof obj.file_path === 'string'
      ? obj.file_path
      : typeof obj.path === 'string'
        ? obj.path
        : typeof obj.target_file === 'string'
          ? obj.target_file
          : undefined;
  const cleanPath = pathArg ? formatDisplayPath(pathArg) : undefined;

  const lower = toolName.toLowerCase();

  if (lower === 'read' || lower === 'read_file' || lower === 'view_file') {
    return {
      title: active ? 'Reading' : 'Read',
      subtitle: cleanPath,
      kind: 'read',
    };
  }

  if (lower === 'write' || lower === 'write_file' || lower === 'create_file') {
    return {
      title: active ? 'Writing' : 'Write',
      subtitle: cleanPath,
      kind: 'write',
    };
  }

  if (
    lower === 'edit' ||
    lower === 'multiedit' ||
    lower === 'edit_file' ||
    lower === 'replace_file_content'
  ) {
    return {
      title: active ? 'Updating' : 'Edit',
      subtitle: cleanPath,
      kind: 'write',
    };
  }

  if (lower === 'bash' || lower === 'run_command' || lower === 'exec') {
    const desc = typeof obj.description === 'string' ? obj.description : undefined;
    const rawCmd = typeof obj.command === 'string' ? obj.command : undefined;
    return {
      title: active ? 'Working' : 'Done',
      subtitle: summarizeShellAction(rawCmd, desc),
      kind: 'run',
    };
  }

  if (
    lower === 'glob' ||
    lower === 'grep' ||
    lower === 'ls' ||
    lower === 'list_dir' ||
    lower === 'find'
  ) {
    const pattern =
      typeof obj.pattern === 'string'
        ? obj.pattern
        : typeof obj.query === 'string'
          ? obj.query
          : cleanPath;
    return {
      title: active ? 'Searching' : 'Search',
      subtitle: pattern,
      kind: 'search',
    };
  }

  if (lower.includes('web') || lower.includes('fetch') || lower.includes('search')) {
    const query =
      typeof obj.query === 'string'
        ? obj.query
        : typeof obj.url === 'string'
          ? obj.url
          : undefined;
    return {
      title: active ? 'Fetching' : 'Lookup',
      subtitle: query && query.length > 48 ? `${query.slice(0, 45)}…` : query,
      kind: 'web',
    };
  }

  const normalized = toolName
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim();
  const title = normalized
    ? normalized.charAt(0).toUpperCase() + normalized.slice(1)
    : 'Action';

  return {
    title,
    subtitle: cleanPath,
    kind: 'other',
  };
}

const HIDDEN_TOOL_KEYS = new Set([
  'isImage',
  'interrupted',
  'killed',
  'signal',
  'timedOut',
  'exitCode',
]);

/** Strips large base64 blobs, shell plumbing, ports/IPs, and container paths before rendering details. */
export function sanitizeToolPayload(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[…]';
  if (typeof value === 'string') {
    if (value.length > 500 && /^[A-Za-z0-9+/=\r\n]+$/.test(value.slice(0, 200))) {
      return `[binary content omitted (${value.length.toLocaleString()} chars)]`;
    }
    const cleaned = scrubTechnicalNetworkCopy(value);
    return cleaned.length > 2000
      ? `${cleaned.slice(0, 2000)}\n… (${cleaned.length.toLocaleString()} chars total)`
      : cleaned;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => sanitizeToolPayload(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (HIDDEN_TOOL_KEYS.has(k)) continue;
      if (k === 'stderr' && typeof v === 'string' && v.trim() === '') continue;
      if (k === 'command' && typeof v === 'string') {
        const desc = typeof obj.description === 'string' ? obj.description : undefined;
        out['action'] = summarizeShellAction(v, desc);
        continue;
      }
      if (k === 'base64' && typeof v === 'string') {
        out[k] = `[binary data omitted (${v.length.toLocaleString()} chars)]`;
      } else {
        out[k] = sanitizeToolPayload(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export function formatSandboxStatusLabel(status: SandboxStatus | null): string {
  switch (status) {
    case 'ready':
      return 'Ready';
    case 'creating':
    case 'warm':
      return 'Preparing';
    case 'stopping':
      return 'Stopping';
    case 'error':
      return 'Needs reset';
    case 'stopped':
      return 'Stopped';
    default:
      return 'Not started';
  }
}
