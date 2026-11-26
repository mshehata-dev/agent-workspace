import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from './App';

describe('App 3-pane layout shell', () => {
  it('renders accessible landmarks, keyboard splitters, compact theme dropdown, and WorkspacePanel', () => {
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
    expect(html).toContain('Create a new project');
  });
});
