import type { PreviewStatusDto, WorkspaceFileNode } from '@agent-workspace/shared';

export interface FlatWorkspaceFile {
  path: string;
  name: string;
  size: number;
}

export type PreviewDocumentKind = 'text' | 'markdown' | 'json' | 'svg';

export interface PreviewDocumentCandidate {
  path: string;
  name: string;
  kind: PreviewDocumentKind;
}

const BUNDLER_CONFIG_NAMES = new Set([
  'vite.config.js',
  'vite.config.ts',
  'vite.config.mjs',
  'vite.config.cjs',
  'next.config.js',
  'next.config.mjs',
  'next.config.ts',
  'nuxt.config.ts',
  'nuxt.config.js',
  'astro.config.mjs',
  'astro.config.ts',
  'svelte.config.js',
  'webpack.config.js',
]);

const SKIPPED_JSON_CONFIGS = new Set([
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'tsconfig.json',
  'jsconfig.json',
]);

export function collectWorkspaceFiles(nodes: WorkspaceFileNode[]): FlatWorkspaceFile[] {
  const out: FlatWorkspaceFile[] = [];
  for (const node of nodes) {
    if (node.type === 'file') {
      out.push({ path: node.path, name: node.name, size: node.size ?? 0 });
    } else if (node.children) {
      out.push(...collectWorkspaceFiles(node.children));
    }
  }
  return out;
}

export function hasStaticHtmlFiles(nodes: WorkspaceFileNode[]): boolean {
  const rootFiles = nodes.filter((node) => node.type === 'file').map((node) => node.name);
  if (rootFiles.some((name) => BUNDLER_CONFIG_NAMES.has(name.toLowerCase()))) {
    return false;
  }
  return rootFiles.some((name) => /\.(?:html|htm)$/i.test(name));
}

export function hasWebProjectFiles(nodes: WorkspaceFileNode[]): boolean {
  const all = collectWorkspaceFiles(nodes);
  return all.some((file) => {
    const lower = file.name.toLowerCase();
    return (
      lower === 'package.json' ||
      /\.(?:html|htm)$/i.test(lower) ||
      BUNDLER_CONFIG_NAMES.has(lower)
    );
  });
}

function classifyDocumentKind(name: string): PreviewDocumentKind | null {
  const lower = name.toLowerCase();
  if (lower.endsWith('.md') || lower.endsWith('.mdx')) return 'markdown';
  if (lower.endsWith('.txt') || lower.endsWith('.log')) return 'text';
  if (lower.endsWith('.svg')) return 'svg';
  if (lower.endsWith('.json') || lower.endsWith('.csv')) return 'json';
  return null;
}

/**
 * Picks a primary document/asset to render in Preview when a workspace holds
 * written text/markdown/SVG/data files instead of a web app.
 */
export function pickPreviewDocumentFile(
  nodes: WorkspaceFileNode[],
): PreviewDocumentCandidate | null {
  if (hasWebProjectFiles(nodes)) {
    return null;
  }

  const all = collectWorkspaceFiles(nodes);
  const scored: Array<{ score: number; candidate: PreviewDocumentCandidate }> = [];

  for (const file of all) {
    const kind = classifyDocumentKind(file.name);
    if (!kind) continue;
    const lowerPath = file.path.toLowerCase();
    if (kind === 'json' && SKIPPED_JSON_CONFIGS.has(file.name.toLowerCase())) {
      continue;
    }

    let score = !lowerPath.includes('/') ? 10 : 0;
    if (lowerPath === 'readme.md') score += 5;
    if (kind === 'markdown' || kind === 'text' || kind === 'svg') score += 4;

    scored.push({
      score,
      candidate: { path: file.path, name: file.name, kind },
    });
  }

  scored.sort(
    (a, b) => b.score - a.score || a.candidate.path.localeCompare(b.candidate.path),
  );
  return scored[0]?.candidate ?? null;
}

export type ResolvedWorkspacePreviewMode =
  | { kind: 'empty' }
  | { kind: 'live' }
  | { kind: 'static'; entryFile: string | null }
  | { kind: 'waiting' }
  | { kind: 'document'; file: PreviewDocumentCandidate }
  | { kind: 'files-only' };

/**
 * Resolves the Preview panel mode cleanly from sandbox readiness, active turn
 * state, backend preview probe status, and current workspace files.
 */
export function resolveWorkspacePreviewMode(params: {
  sandboxReady: boolean;
  isTurnActive: boolean;
  files: WorkspaceFileNode[];
  previewStatus?: PreviewStatusDto | null;
}): ResolvedWorkspacePreviewMode {
  const { sandboxReady, isTurnActive, files, previewStatus } = params;
  const allFiles = collectWorkspaceFiles(files);
  if (!sandboxReady || allFiles.length === 0) {
    return { kind: 'empty' };
  }

  if (previewStatus?.mode === 'live') {
    return { kind: 'live' };
  }

  if (previewStatus?.mode === 'static') {
    return { kind: 'static', entryFile: previewStatus.entryFile };
  }

  if (previewStatus == null && hasStaticHtmlFiles(files)) {
    const html = allFiles.find(
      (f) => /\.(?:html|htm)$/i.test(f.name) && !f.path.includes('/'),
    );
    return { kind: 'static', entryFile: html?.name ?? null };
  }

  if (isTurnActive || (previewStatus == null && hasWebProjectFiles(files))) {
    return { kind: 'waiting' };
  }

  const doc = pickPreviewDocumentFile(files);
  if (doc) {
    return { kind: 'document', file: doc };
  }

  return { kind: 'files-only' };
}
