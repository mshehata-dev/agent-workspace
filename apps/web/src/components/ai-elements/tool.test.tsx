import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Tool, ToolHeader } from './tool';

describe('ToolHeader status indicator (Phase-0 Fix #1)', () => {
  it('shows active spinner chip only when turn is actively streaming', () => {
    const activeHtml = renderToStaticMarkup(
      <Tool>
        <ToolHeader
          type="tool-bash"
          title="Running"
          subtitle="npm run dev"
          state="input-available"
          isTurnActive
        />
      </Tool>,
    );

    expect(activeHtml).toContain('Running');
    expect(activeHtml).toContain('animate-spin');
  });

  it('shows calm Interrupted chip without spinner when parent turn is inactive', () => {
    const stoppedHtml = renderToStaticMarkup(
      <Tool>
        <ToolHeader
          type="tool-bash"
          title="Run"
          subtitle="npm run dev"
          state="input-available"
          isTurnActive={false}
        />
      </Tool>,
    );

    expect(stoppedHtml).toContain('Interrupted');
    expect(stoppedHtml).not.toContain('animate-spin');
  });
});
