import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AgentQuestionCard } from './AgentQuestionCard';

describe('AgentQuestionCard', () => {
  it('renders interactive choices, secret freeform input, and Continue action', () => {
    const html = renderToStaticMarkup(
      <AgentQuestionCard
        toolCallId="tc-1"
        questions={[
          {
            id: 'q1',
            header: 'Framework',
            question: 'Which framework should we use?',
            options: [
              { id: 'react', label: 'React' },
              { id: 'vue', label: 'Vue' },
            ],
          },
          {
            id: 'q2',
            question: 'Provide API secret token',
            allowFreeForm: { secret: true },
          },
        ]}
        onSubmit={vi.fn()}
      />,
    );

    expect(html).toContain('Input needed');
    expect(html).toContain('Framework');
    expect(html).toContain('Which framework should we use?');
    expect(html).toContain('React');
    expect(html).toContain('type="password"');
    expect(html).toContain('Continue');
  });

  it('renders read-only answered state with saved response when completed', () => {
    const html = renderToStaticMarkup(
      <AgentQuestionCard
        toolCallId="tc-2"
        questions={[
          {
            id: 'q1',
            question: 'Pick a theme',
            options: [{ id: 'dark', label: 'Dark' }],
          },
        ]}
        existingOutput={{
          action: 'answered',
          answers: {
            q1: { optionIds: ['dark'], freeform: 'Slate dark' },
          },
        }}
        onSubmit={vi.fn()}
      />,
    );

    expect(html).toContain('Answered');
    expect(html).toContain('Slate dark');
    expect(html).not.toContain('Continue');
  });
});
