import type { ChatSummaryDto } from '@agent-workspace/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ChatSidebar } from './ChatSidebar';

const baseChat: ChatSummaryDto = {
  id: '11111111-1111-4111-8111-111111111111',
  title: 'Build Landing Page',
  defaultHarness: 'claude-code',
  defaultModel: 'claude-sonnet-5-5',
  sandboxStatus: 'ready',
  previewPort: null,
  activeTurnId: null,
  activeStreamId: null,
  activeTurnStatus: null,
  totalCostUsd: 0.0124,
  createdAt: '2026-11-26T12:00:00.000Z',
  updatedAt: '2026-11-26T12:01:00.000Z',
};

describe('ChatSidebar', () => {
  it('renders empty state when no chats exist', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <ChatSidebar
          chats={[]}
          activeChatId={null}
          creating={false}
          onSelectChat={vi.fn()}
          onCreateChat={vi.fn()}
          onRenameChat={vi.fn()}
          onDeleteChat={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(html).toContain('aria-label="Conversations"');
    expect(html).toContain('New chat');
    expect(html).toContain('No conversations yet.');
  });

  it('renders chat status badges and non-hover accessible action button without price chips', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <ChatSidebar
          chats={[
            baseChat,
            {
              ...baseChat,
              id: '22222222-2222-4222-8222-222222222222',
              title: 'Fix Auth Flow',
              sandboxStatus: 'error',
              activeTurnStatus: 'WAITING_FOR_USER',
              totalCostUsd: 0,
            },
          ]}
          activeChatId={baseChat.id}
          creating={false}
          onSelectChat={vi.fn()}
          onCreateChat={vi.fn()}
          onRenameChat={vi.fn()}
          onDeleteChat={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(html).toContain('Build Landing Page');
    expect(html).not.toContain('$');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('Needs reset');
    expect(html).toContain('Needs reply');
    expect(html).toContain('[@media(hover:none)]:opacity-100');
  });

  it('renders bottom-right progress spinner for in-progress turns and unread dot for inactive finished chats', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <ChatSidebar
          chats={[
            {
              ...baseChat,
              id: '11111111-1111-4111-8111-111111111111',
              title: 'Starting Turn',
              activeTurnStatus: 'STARTING_SANDBOX',
            },
            {
              ...baseChat,
              id: '22222222-2222-4222-8222-222222222222',
              title: 'Finished Background Chat',
              activeTurnStatus: null,
            },
          ]}
          activeChatId="11111111-1111-4111-8111-111111111111"
          unreadChatIds={new Set(['22222222-2222-4222-8222-222222222222'])}
          creating={false}
          onSelectChat={vi.fn()}
          onCreateChat={vi.fn()}
          onRenameChat={vi.fn()}
          onDeleteChat={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(html).toContain('aria-label="Working"');
    expect(html).toContain('animate-spin');
    expect(html).toContain('aria-label="New reply"');
    expect(html).not.toContain('>Working<');
  });
});
