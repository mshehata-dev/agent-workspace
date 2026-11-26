import type { SandboxDto, WorkspaceFileNode } from '@agent-workspace/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { WorkspacePanel } from './WorkspacePanel';

const readySandbox: SandboxDto = {
  id: 'sb-1',
  chatId: '11111111-1111-4111-8111-111111111111',
  containerId: 'c-1',
  status: 'ready',
  errorMessage: null,
  agentSessionId: null,
  previewPort: 8080,
  lastActiveAt: '2026-11-26T12:00:00.000Z',
  snapshotKey: null,
  createdAt: '2026-11-26T12:00:00.000Z',
  updatedAt: '2026-11-26T12:00:00.000Z',
};

const sampleFiles: WorkspaceFileNode[] = [
  {
    name: 'src',
    path: 'src',
    type: 'directory',
    children: [
      { name: 'App.tsx', path: 'src/App.tsx', type: 'file', size: 120 },
    ],
  },
  { name: 'hello.html', path: 'hello.html', type: 'file', size: 64 },
];

describe('WorkspacePanel', () => {
  it('renders Preview / Files tabs, responsive viewport controls, iframe, and code viewer', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <WorkspacePanel
          chatId={readySandbox.chatId}
          sandbox={readySandbox}
          files={sampleFiles}
          filesLoading={false}
          filesError={null}
          selectedFilePath="hello.html"
          selectedFileContent={{
            path: 'hello.html',
            content: '<h1>Hello from Agent Workspace</h1>',
            size: 35,
            isBinary: false,
          }}
          fileContentLoading={false}
          fileContentError={null}
          verifyingSandbox={false}
          recreatingSandbox={false}
          resolvedTheme="dark"
          onRefreshFiles={vi.fn()}
          onSelectFile={vi.fn()}
          onVerifySandbox={vi.fn()}
          onRecreateSandbox={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(html).toContain('role="tablist"');
    expect(html).toContain('Preview');
    expect(html).toContain('Files');
    expect(html).toContain('Desktop view');
    expect(html).toContain('Tablet view');
    expect(html).toContain('Mobile view');
    expect(html).toContain('App preview');
    expect(html).toContain('/api/chats/11111111-1111-4111-8111-111111111111/preview/');
    expect(html).toContain('App.tsx');
    expect(html).toContain('hello.html');
    expect(html).toContain('1 lines');
    expect(html).toContain('35 B');
  });

  it('keeps Needs reset status pill on one line and displays restart banner (Phase-0 Fix #3)', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <WorkspacePanel
          chatId={readySandbox.chatId}
          sandbox={{
            ...readySandbox,
            status: 'error',
            errorMessage: 'Container exited',
          }}
          files={[]}
          filesLoading={false}
          filesError={null}
          selectedFilePath={null}
          selectedFileContent={null}
          fileContentLoading={false}
          fileContentError={null}
          verifyingSandbox={false}
          recreatingSandbox={false}
          onRefreshFiles={vi.fn()}
          onSelectFile={vi.fn()}
          onVerifySandbox={vi.fn()}
          onRecreateSandbox={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(html).toContain('Needs reset');
    expect(html).toContain('whitespace-nowrap');
    expect(html).toContain('Project workspace needs a restart');
    expect(html).toContain('Restart');
  });

  it('hides live preview iframe and shows calm empty state when workspace has no files even if sandbox is ready', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <WorkspacePanel
          chatId={readySandbox.chatId}
          sandbox={readySandbox}
          isTurnActive={false}
          files={[]}
          filesLoading={false}
          filesError={null}
          selectedFilePath={null}
          selectedFileContent={null}
          fileContentLoading={false}
          fileContentError={null}
          verifyingSandbox={false}
          recreatingSandbox={false}
          onRefreshFiles={vi.fn()}
          onSelectFile={vi.fn()}
          onVerifySandbox={vi.fn()}
          onRecreateSandbox={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('Live App');
    expect(html).toContain('App Preview');
    expect(html).toContain('Waiting for your app');
    expect(html).toContain('Your live preview will appear here');
    const htmlWithoutClassAttrs = html.replace(/\sclass="[^"]*"/g, '');
    expect(htmlWithoutClassAttrs).not.toMatch(/\b(sandbox|container|dev server|port\s*8080)\b/i);
  });

  it('renders readable File Preview without an infinite spinner when workspace holds only story.txt', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <WorkspacePanel
          chatId={readySandbox.chatId}
          sandbox={readySandbox}
          isTurnActive={false}
          files={[{ name: 'story.txt', path: 'story.txt', type: 'file', size: 42 }]}
          filesLoading={false}
          filesError={null}
          selectedFilePath={null}
          selectedFileContent={null}
          fileContentLoading={false}
          fileContentError={null}
          previewStatus={{ mode: 'none', entryFile: null }}
          previewDocContent={{
            path: 'story.txt',
            content: 'Captain Mira reached Kepler-442.',
            size: 32,
            isBinary: false,
          }}
          verifyingSandbox={false}
          recreatingSandbox={false}
          onRefreshFiles={vi.fn()}
          onSelectFile={vi.fn()}
          onVerifySandbox={vi.fn()}
          onRecreateSandbox={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('Live App');
    expect(html).toContain('File Preview');
    expect(html).toContain('story.txt');
    expect(html).toContain('Captain Mira reached Kepler-442.');
    expect(html).toContain('Open in Files');
  });

  it('labels static HTML fallback cleanly as Static Preview', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <WorkspacePanel
          chatId={readySandbox.chatId}
          sandbox={readySandbox}
          isTurnActive={false}
          files={[{ name: 'hello.html', path: 'hello.html', type: 'file', size: 32 }]}
          filesLoading={false}
          filesError={null}
          selectedFilePath={null}
          selectedFileContent={null}
          fileContentLoading={false}
          fileContentError={null}
          previewStatus={{ mode: 'static', entryFile: 'hello.html' }}
          verifyingSandbox={false}
          recreatingSandbox={false}
          onRefreshFiles={vi.fn()}
          onSelectFile={vi.fn()}
          onVerifySandbox={vi.fn()}
          onRecreateSandbox={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(html).toContain('<iframe');
    expect(html).toContain('Static Preview');
    expect(html).toContain('App preview');
  });
});
