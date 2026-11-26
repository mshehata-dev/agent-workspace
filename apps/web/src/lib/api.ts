import type {
  ChatDetailDto,
  ChatSummaryDto,
  CreateChatInput,
  HARNESS_CATALOG,
  PreviewStatusDto,
  SandboxDto,
  UpdateChatInput,
  WorkspaceFileContentDto,
  WorkspaceFileNode,
} from '@agent-workspace/shared';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const data = (await response.json()) as { message?: string };
      if (data?.message) message = data.message;
    } catch {
      // Ignore parse error
    }
    throw new ApiError(response.status, message);
  }

  return (await response.json()) as T;
}

export interface HarnessesCatalogResponse {
  harnesses: typeof HARNESS_CATALOG;
  configured: boolean;
}

export interface SandboxPoolStatus {
  targetSize: number;
  availableCount: number;
  replenishingCount: number;
}

export function resolveApiOrigin(
  locationLike?: Pick<Location, 'protocol' | 'hostname' | 'port'>,
  explicitOrigin?: string,
): string {
  const cleanedExplicit = explicitOrigin?.trim().replace(/\/+$/, '');
  if (cleanedExplicit) return cleanedExplicit;

  const loc = locationLike ?? (typeof window !== 'undefined' ? window.location : undefined);
  if (loc && (loc.port === '5173' || loc.port === '4173')) {
    return `${loc.protocol}//${loc.hostname}:3005`;
  }
  return '';
}

export function buildPreviewUrl(params: {
  chatId: string;
  origin?: string;
  refreshTick?: number;
  theme?: 'light' | 'dark';
}): string {
  const base = `${params.origin ?? ''}/api/chats/${encodeURIComponent(params.chatId)}/preview/`;
  const search = new URLSearchParams();
  if (params.refreshTick) search.set('_t', String(params.refreshTick));
  if (params.theme) search.set('__aw_theme', params.theme);
  const qs = search.toString();
  return qs ? `${base}?${qs}` : base;
}

export const apiClient = {
  listChats(): Promise<ChatSummaryDto[]> {
    return requestJson('/api/chats');
  },

  createChat(input: CreateChatInput = {}): Promise<ChatSummaryDto> {
    return requestJson('/api/chats', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  getChatDetail(chatId: string): Promise<ChatDetailDto> {
    return requestJson(`/api/chats/${encodeURIComponent(chatId)}`);
  },

  updateChat(chatId: string, input: UpdateChatInput): Promise<ChatSummaryDto> {
    return requestJson(`/api/chats/${encodeURIComponent(chatId)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },

  deleteChat(chatId: string): Promise<{ deleted: true; id: string }> {
    return requestJson(`/api/chats/${encodeURIComponent(chatId)}`, {
      method: 'DELETE',
    });
  },

  getHarnesses(): Promise<HarnessesCatalogResponse> {
    return requestJson('/api/harnesses');
  },

  async getSandboxStatus(chatId: string): Promise<SandboxDto | null> {
    const data = await requestJson<{ sandbox: SandboxDto | null }>(
      `/api/chats/${encodeURIComponent(chatId)}/sandbox`,
    );
    return data.sandbox;
  },

  async resetSandbox(chatId: string): Promise<SandboxDto> {
    const data = await requestJson<{ sandbox: SandboxDto }>(
      `/api/chats/${encodeURIComponent(chatId)}/sandbox/reset`,
      { method: 'POST' },
    );
    return data.sandbox;
  },

  getSandboxPoolStatus(): Promise<SandboxPoolStatus> {
    return requestJson('/api/sandboxes/pool');
  },

  async listWorkspaceFiles(chatId: string): Promise<WorkspaceFileNode[]> {
    const data = await requestJson<{ files: WorkspaceFileNode[] }>(
      `/api/chats/${encodeURIComponent(chatId)}/files`,
    );
    return data.files;
  },

  getPreviewStatus(chatId: string): Promise<PreviewStatusDto> {
    return requestJson(`/api/chats/${encodeURIComponent(chatId)}/preview-status`);
  },

  readWorkspaceFile(chatId: string, filePath: string): Promise<WorkspaceFileContentDto> {
    const query = new URLSearchParams({ path: filePath }).toString();
    return requestJson(`/api/chats/${encodeURIComponent(chatId)}/files/content?${query}`);
  },

  stopTurn(chatId: string): Promise<{ stopped: boolean; turnId: string | null }> {
    return requestJson(`/api/chats/${encodeURIComponent(chatId)}/stop`, {
      method: 'POST',
    });
  },

  getPreviewUrl(
    chatId: string,
    refreshTick?: number,
    theme?: 'light' | 'dark',
  ): string {
    const origin = resolveApiOrigin(
      undefined,
      import.meta.env.VITE_API_ORIGIN as string | undefined,
    );
    return buildPreviewUrl({ chatId, origin, refreshTick, theme });
  },
};
