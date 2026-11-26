import type { WorkspaceFileNode } from '@agent-workspace/shared';
import { describe, expect, it } from 'vitest';
import {
  hasStaticHtmlFiles,
  hasWebProjectFiles,
  pickPreviewDocumentFile,
  resolveWorkspacePreviewMode,
} from './workspace-preview';

describe('workspace-preview classification', () => {
  it('classifies text-only workspaces (like story.txt) as document preview when turn is idle', () => {
    const files: WorkspaceFileNode[] = [
      { name: 'story.txt', path: 'story.txt', type: 'file', size: 1024 },
    ];

    expect(hasWebProjectFiles(files)).toBe(false);
    expect(hasStaticHtmlFiles(files)).toBe(false);
    expect(pickPreviewDocumentFile(files)).toEqual({
      path: 'story.txt',
      name: 'story.txt',
      kind: 'text',
    });

    expect(
      resolveWorkspacePreviewMode({
        sandboxReady: true,
        isTurnActive: false,
        files,
        previewStatus: { mode: 'none', entryFile: null },
      }),
    ).toEqual({
      kind: 'document',
      file: { path: 'story.txt', name: 'story.txt', kind: 'text' },
    });
  });

  it('classifies standalone HTML workspaces as static preview and Vite apps via live probe', () => {
    const staticFiles: WorkspaceFileNode[] = [
      { name: 'hello.html', path: 'hello.html', type: 'file', size: 120 },
    ];
    expect(hasStaticHtmlFiles(staticFiles)).toBe(true);
    expect(
      resolveWorkspacePreviewMode({
        sandboxReady: true,
        isTurnActive: false,
        files: staticFiles,
        previewStatus: { mode: 'static', entryFile: 'hello.html' },
      }),
    ).toEqual({ kind: 'static', entryFile: 'hello.html' });

    const viteFiles: WorkspaceFileNode[] = [
      { name: 'package.json', path: 'package.json', type: 'file', size: 220 },
      { name: 'vite.config.js', path: 'vite.config.js', type: 'file', size: 150 },
      { name: 'index.html', path: 'index.html', type: 'file', size: 300 },
    ];
    expect(hasStaticHtmlFiles(viteFiles)).toBe(false);
    expect(hasWebProjectFiles(viteFiles)).toBe(true);
    expect(
      resolveWorkspacePreviewMode({
        sandboxReady: true,
        isTurnActive: false,
        files: viteFiles,
        previewStatus: { mode: 'live', entryFile: null },
      }),
    ).toEqual({ kind: 'live' });
    expect(
      resolveWorkspacePreviewMode({
        sandboxReady: true,
        isTurnActive: false,
        files: viteFiles,
        previewStatus: { mode: 'none', entryFile: null },
      }),
    ).toEqual({ kind: 'files-only' });
  });
});
