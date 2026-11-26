import { posix } from 'node:path';
import type { WorkspaceFileNode } from '@agent-workspace/shared';

const PREVIEW_PATH_REGEX = /^\/api\/chats\/([0-9a-f-]{36})\/preview(\/.*)?$/i;
const REFERER_PREVIEW_REGEX = /\/api\/chats\/([0-9a-f-]{36})\/preview/i;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const PREVIEW_CHAT_COOKIE = 'aw_preview_chat';
export const PREVIEW_THEME_COOKIE = 'aw_preview_theme';
export type PreviewTheme = 'light' | 'dark';

export function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  for (const segment of cookieHeader.split(';')) {
    const idx = segment.indexOf('=');
    if (idx <= 0) continue;
    const key = segment.slice(0, idx).trim();
    const rawValue = segment.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawValue);
    } catch {
      result[key] = rawValue;
    }
  }
  return result;
}

export function extractChatIdFromPreviewUrl(rawUrl: string): string | null {
  const pathname = rawUrl.split('?')[0] ?? rawUrl;
  const match = PREVIEW_PATH_REGEX.exec(pathname);
  return match?.[1] ?? null;
}

export function extractChatIdFromReferer(referer?: string): string | null {
  if (!referer) return null;
  const match = REFERER_PREVIEW_REGEX.exec(referer);
  return match?.[1] ?? null;
}

/**
 * Resolves the target sandbox chat ID from an explicit preview route,
 * Referer header, or `aw_preview_chat` cookie set by the iframe root load.
 */
export function resolvePreviewChatId(params: {
  url: string;
  referer?: string;
  cookieHeader?: string;
}): string | null {
  const fromPath = extractChatIdFromPreviewUrl(params.url);
  if (fromPath) return fromPath;

  const fromReferer = extractChatIdFromReferer(params.referer);
  if (fromReferer) return fromReferer;

  const cookies = parseCookieHeader(params.cookieHeader);
  const fromCookie = cookies[PREVIEW_CHAT_COOKIE];
  if (fromCookie && UUID_REGEX.test(fromCookie)) {
    return fromCookie;
  }

  return null;
}

/**
 * Strips `/api/chats/:chatId/preview` prefix and internal `__aw_theme` query
 * parameters before forwarding the request to the sandbox dev server.
 */
export function stripPreviewPrefixAndInternalParams(
  rawUrl: string,
  chatId: string,
): { targetUrl: string; theme: PreviewTheme | null } {
  const parsed = new URL(rawUrl, 'http://localhost');
  const rawTheme = parsed.searchParams.get('__aw_theme');
  const theme: PreviewTheme | null =
    rawTheme === 'dark' || rawTheme === 'light' ? rawTheme : null;

  parsed.searchParams.delete('__aw_theme');

  const prefix = `/api/chats/${chatId}/preview`;
  let nextPath = parsed.pathname;
  if (nextPath.toLowerCase().startsWith(prefix.toLowerCase())) {
    nextPath = nextPath.slice(prefix.length) || '/';
  }
  if (!nextPath.startsWith('/')) {
    nextPath = `/${nextPath}`;
  }

  const query = parsed.searchParams.toString();
  return {
    targetUrl: query ? `${nextPath}?${query}` : nextPath,
    theme,
  };
}

export function isLikelyDocumentRequest(params: {
  url: string;
  acceptHeader?: string;
  secFetchDest?: string;
}): boolean {
  if (params.secFetchDest === 'iframe' || params.secFetchDest === 'document') {
    return true;
  }
  const accept = params.acceptHeader?.toLowerCase() ?? '';
  if (accept.includes('text/html')) {
    return true;
  }
  const pathname = (params.url.split('?')[0] ?? '').toLowerCase();
  if (pathname === '/' || pathname.endsWith('/preview') || pathname.endsWith('/preview/')) {
    return true;
  }
  return false;
}

export function toWebSocketTargetUrl(httpUrl: string): string {
  return httpUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
}

export function renderWaitingHtml(params: {
  theme: PreviewTheme | null;
  title: string;
  message: string;
}): string {
  const colorScheme = params.theme ?? 'light dark';
  const isDark = params.theme === 'dark';
  const bg = isDark ? '#0f1115' : params.theme === 'light' ? '#fafafa' : 'Canvas';
  const fg = isDark ? '#e5e7eb' : params.theme === 'light' ? '#18181b' : 'CanvasText';
  const muted = isDark ? '#9ca3af' : '#71717a';
  const cardBg = isDark ? '#181b20' : params.theme === 'light' ? '#ffffff' : 'Canvas';
  const border = isDark ? '#27272a' : '#e4e4e7';

  const escapeHtml = (input: string) =>
    input
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  return `<!doctype html>
<html lang="en" data-aw-waiting="true" style="color-scheme: ${colorScheme}">
  <head>
    <meta charset="utf-8" />
    <meta name="color-scheme" content="${colorScheme}" />
    <meta http-equiv="refresh" content="2" />
    <title>${escapeHtml(params.title)}</title>
    <style>
      body {
        margin: 0;
        min-height: 100vh;
        display: grid;
        place-items: center;
        background: ${bg};
        color: ${fg};
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      }
      .card {
        max-width: 360px;
        padding: 20px 24px;
        border-radius: 12px;
        border: 1px solid ${border};
        background: ${cardBg};
        text-align: center;
      }
      .spinner {
        width: 22px;
        height: 22px;
        margin: 0 auto 12px;
        border-radius: 999px;
        border: 2px solid ${border};
        border-top-color: ${fg};
        animation: spin 0.9s linear infinite;
      }
      @media (prefers-reduced-motion: reduce) {
        .spinner {
          animation-duration: 3s;
        }
      }
      @media (forced-colors: active) {
        .spinner {
          border-color: GrayText;
          border-top-color: CanvasText;
        }
      }
      @keyframes spin {
        to {
          transform: rotate(360deg);
        }
      }
      h1 { font-size: 14px; font-weight: 600; margin: 0 0 6px; }
      p { font-size: 12.5px; color: ${muted}; margin: 0; line-height: 1.45; }
    </style>
  </head>
  <body>
    <main class="card">
      <div
        role="progressbar"
        aria-label="${escapeHtml(params.title)}"
        aria-valuetext="Loading"
        class="spinner"
      ></div>
      <h1>${escapeHtml(params.title)}</h1>
      <p>${escapeHtml(params.message)}</p>
    </main>
  </body>
</html>`;
}

const STATIC_MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

const BUNDLER_CONFIG_FILES = new Set([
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

export function getStaticMimeType(filePath: string): string {
  const ext = posix.extname(filePath).toLowerCase();
  return STATIC_MIME_TYPES[ext] ?? 'application/octet-stream';
}

export function hasUnbundledModuleScript(html: string): boolean {
  return /<script\b[^>]*\bsrc\s*=\s*["'][^"']+\.(?:tsx?|jsx)(?:["'?#])/i.test(html);
}

/**
 * Picks a root static HTML entry file when a workspace contains standalone
 * web files rather than a dev-server-backed bundler project.
 */
export function findStaticHtmlEntry(files: WorkspaceFileNode[]): string | null {
  const rootFiles = files.filter((node) => node.type === 'file').map((node) => node.name);
  if (rootFiles.some((name) => BUNDLER_CONFIG_FILES.has(name.toLowerCase()))) {
    return null;
  }

  const exactIndex = rootFiles.find((name) => name.toLowerCase() === 'index.html');
  if (exactIndex) return exactIndex;

  const firstHtml = rootFiles.find((name) => /\.(?:html|htm)$/i.test(name));
  return firstHtml ?? null;
}
