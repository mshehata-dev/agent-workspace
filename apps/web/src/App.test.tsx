import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_HARNESS,
  DEFAULT_MODEL,
  type ChatSummaryDto,
} from '@agent-workspace/shared';
import { App } from './App';
import { createAppQueryClient, queryKeys } from './lib/query-client';

describe('App 3-pane layout shell', () => {
  it('renders accessible landmarks, keyboard splitters, compact theme dropdown, loading shell, and WorkspacePanel', () => {
    const html = renderToStaticMarkup(<App />);

    expect(html).toContain('aria-label="Conversations"');
    expect(html).toContain('aria-label="Workspace"');
    expect(html).toContain('Preview');
    expect(html).toContain('Files');
    expect(html).toContain('role="separator"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('aria-label="Resize sidebar"');
    expect(html).toContain('aria-label="Resize project panel"');
    expect(html).toContain('aria-label="Color theme"');
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).not.toContain('aria-label="Color theme" class="inline-flex items-center rounded-full border');
    expect(html).not.toContain('$');
    expect(html).toContain('Loading conversations…');
    expect(html).toContain('Connecting to workspace…');
    expect(html).not.toContain('Request failed');
  });

  it('renders empty project creation prompt once chats resolve with no conversations', () => {
    const queryClient = createAppQueryClient();
    queryClient.setQueryData<ChatSummaryDto[]>(queryKeys.chats, []);
    queryClient.setQueryData(queryKeys.harnesses, {
      configured: true,
      defaultHarness: DEFAULT_HARNESS,
      defaultModel: DEFAULT_MODEL,
      harnesses: [],
    });

    const html = renderToStaticMarkup(<App queryClient={queryClient} />);

    expect(html).toContain('Create a new project');
    expect(html).toContain('No conversations yet');
  });

  it('renders header total conversation cost pill when active chat has recorded usage cost', () => {
    const queryClient = createAppQueryClient();
    const activeChat: ChatSummaryDto = {
      id: '33333333-3333-4333-8333-333333333333',
      title: 'Cost Header Chat',
      defaultHarness: DEFAULT_HARNESS,
      defaultModel: DEFAULT_MODEL,
      sandboxStatus: 'ready',
      previewPort: 8080,
      activeTurnId: null,
      activeStreamId: null,
      activeTurnStatus: null,
      totalCostUsd: 0.084,
      createdAt: '2026-11-26T12:00:00.000Z',
      updatedAt: '2026-11-26T12:01:00.000Z',
    };

    queryClient.setQueryData<ChatSummaryDto[]>(queryKeys.chats, [activeChat]);
    queryClient.setQueryData(queryKeys.harnesses, {
      configured: true,
      defaultHarness: DEFAULT_HARNESS,
      defaultModel: DEFAULT_MODEL,
      harnesses: [],
    });
    queryClient.setQueryData(queryKeys.chatDetail(activeChat.id), {
      chat: activeChat,
      sandbox: null,
      activeTurn: null,
      messages: [],
    });

    const html = renderToStaticMarkup(<App queryClient={queryClient} />);

    expect(html).toContain('Cost Header Chat');
    expect(html).toContain('$0.08');
  });
});
