import type { ChatDetailDto } from '@agent-workspace/shared';
import type { UIMessage } from 'ai';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ChatPane, STARTER_PROMPTS, TurnUsageBreakdownCard } from './ChatPane';

const sampleChat: ChatDetailDto['chat'] = {
  id: '11111111-1111-4111-8111-111111111111',
  title: 'Landing Page',
  defaultHarness: 'claude-code',
  defaultModel: 'claude-sonnet-5-5',
  sandboxStatus: 'ready',
  previewPort: null,
  activeTurnId: null,
  activeStreamId: null,
  activeTurnStatus: null,
  totalCostUsd: 0.0142,
  createdAt: '2026-11-26T12:00:00.000Z',
  updatedAt: '2026-11-26T12:01:00.000Z',
};

describe('ChatPane', () => {
  it('renders starter suggestions and bottom-spaced conversation log on empty chat', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <ChatPane
          chat={sampleChat}
          sandbox={null}
          activeTurn={null}
          initialMessages={[]}
          apiConfigured
          onTurnFinished={vi.fn()}
          onToolActivity={vi.fn()}
          onHarnessSettingsChange={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(html).toContain('What would you like to build?');
    expect(html).toContain('Landing page with dark mode');
    expect(html).toContain('Interactive task tracker');
    expect(html).toContain('Guided app (asks you first)');
    expect(html).toContain('pb-12');

    const interactiveStarter = STARTER_PROMPTS.find((item) => item.interactive);
    expect(interactiveStarter?.prompt).toContain('askUserQuestions');
    expect(interactiveStarter?.label.length).toBeLessThan(interactiveStarter!.prompt.length);
  });

  it('renders turn telemetry, non-spinning stopped tools, and WAITING_FOR_USER banner', () => {
    const initialMessages: UIMessage[] = [
      {
        id: 'u-1',
        role: 'user',
        parts: [{ type: 'text', text: 'Build a counter' }],
      },
      {
        id: 'a-1',
        role: 'assistant',
        parts: [
          {
            type: 'tool-write_file',
            toolCallId: 'tc-write-1',
            state: 'output-available',
            input: { file_path: '/workspace/index.html' },
            output: 'written',
          } as unknown as UIMessage['parts'][number],
          {
            type: 'text',
            text: 'Created `index.html`.',
          },
        ],
        metadata: {
          activeDurationMs: 12_400,
          pausedDurationMs: 0,
          usage: {
            inputTokens: 1200,
            outputTokens: 320,
            cacheReadTokens: 800,
            cacheWriteTokens: 0,
            costUsd: 0.0042,
          },
        },
      },
    ];

    const html = renderToStaticMarkup(
      <TooltipProvider>
        <ChatPane
          chat={sampleChat}
          sandbox={null}
          activeTurn={{
            id: '22222222-2222-4222-8222-222222222222',
            chatId: sampleChat.id,
            harness: 'claude-code',
            model: 'claude-sonnet-5-5',
            status: 'WAITING_FOR_USER',
            activeStreamId: null,
            pendingQuestion: null,
            errorMessage: null,
            startedAt: '2026-11-26T12:00:00.000Z',
            pausedAt: '2026-11-26T12:00:10.000Z',
            endedAt: null,
            pausedDurationMs: 0,
            activeDurationMs: null,
            usage: null,
          }}
          initialMessages={initialMessages}
          apiConfigured
          onTurnFinished={vi.fn()}
          onToolActivity={vi.fn()}
          onHarnessSettingsChange={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(html).toContain('Worked for 12s');
    expect(html).toContain('2.3k tokens');
    expect(html).toContain('$0.0042');
    expect(html).toContain('Write');
    expect(html).toContain('index.html');
    expect(html).toContain('Waiting for your answer above to continue.');
    expect(html).not.toContain('animate-spin');
  });

  it('shows Stop response action when server activeTurn is still RUNNING', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <ChatPane
          chat={sampleChat}
          sandbox={null}
          activeTurn={{
            id: '33333333-3333-4333-8333-333333333333',
            chatId: sampleChat.id,
            harness: 'claude-code',
            model: 'claude-sonnet-5-5',
            status: 'RUNNING',
            activeStreamId: null,
            pendingQuestion: null,
            errorMessage: null,
            startedAt: '2026-11-26T12:00:00.000Z',
            pausedAt: null,
            endedAt: null,
            pausedDurationMs: 0,
            activeDurationMs: null,
            usage: null,
          }}
          initialMessages={[]}
          apiConfigured
          onTurnFinished={vi.fn()}
          onToolActivity={vi.fn()}
          onHarnessSettingsChange={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(html).toContain('aria-label="Stop response"');
    expect(html).toContain('Preparing your workspace…');
  });

  it('renders clear Stopped by user feedback when a turn is cancelled before generating output', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <ChatPane
          chat={sampleChat}
          sandbox={null}
          activeTurn={null}
          initialMessages={[
            {
              id: 'u-stop-early',
              role: 'user',
              parts: [{ type: 'text', text: 'Create a CV generator' }],
            },
            {
              id: 'a-stop-early',
              role: 'assistant',
              parts: [],
              metadata: {
                stopped: true,
                activeDurationMs: 1_200,
              },
            },
          ]}
          apiConfigured
          onTurnFinished={vi.fn()}
          onToolActivity={vi.fn()}
          onHarnessSettingsChange={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(html).toContain('Response stopped by user.');
    expect(html).toContain('Stopped by user');
    expect(html).toContain('Worked for 1s');
    expect(html).not.toContain('$');
  });

  it('renders detailed per-model token and context usage breakdown table', () => {
    const html = renderToStaticMarkup(
      <TurnUsageBreakdownCard
        usage={{
          inputTokens: 3_100,
          cacheReadTokens: 38_000,
          cacheWriteTokens: 4_200,
          outputTokens: 2_600,
          costUsd: 0.084,
          contextUsedTokens: 47_900,
          contextLimitTokens: 200_000,
          byModel: [
            {
              model: 'claude-sonnet-5-5',
              inputTokens: 3_100,
              cacheReadTokens: 38_000,
              cacheWriteTokens: 4_200,
              outputTokens: 2_600,
              costUsd: 0.079,
            },
            {
              model: 'anthropic/claude-haiku-5-5',
              inputTokens: 900,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
              outputTokens: 200,
              costUsd: 0.005,
            },
          ],
        }}
      />,
    );

    expect(html).toContain('Usage for this reply');
    expect(html).toContain('sonnet-5-5');
    expect(html).toContain('haiku-5-5');
    expect(html).toContain('3.1k');
    expect(html).toContain('38k / 4.2k');
    expect(html).toContain('Context used');
    expect(html).toContain('48k / 200k');
  });
});
