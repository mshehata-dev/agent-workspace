import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from './App';

describe('App 3-pane layout shell', () => {
  it('renders accessible landmarks, keyboard-focusable splitters, and 3-state theme control', () => {
    const html = renderToStaticMarkup(<App />);

    expect(html).toContain('aria-label="Conversations"');
    expect(html).toContain('aria-label="Workspace"');
    expect(html).toContain('role="separator"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('aria-label="Resize sidebar"');
    expect(html).toContain('aria-label="Resize project panel"');
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Color theme"');
    expect(html).toContain('System theme (Currently');
    expect(html).toContain('Create a new project');
  });
});
