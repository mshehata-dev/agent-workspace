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
<html lang="en" style="color-scheme: ${colorScheme}">
  <head>
    <meta charset="utf-8" />
    <meta name="color-scheme" content="${colorScheme}" />
    <meta http-equiv="refresh" content="2" />
    <title>${escapeHtml(params.title)}</title>
    <style>
      @property --arc-start {
        syntax: "<angle>";
        inherits: false;
        initial-value: 0deg;
      }
      @property --arc-end {
        syntax: "<angle>";
        inherits: false;
        initial-value: 158deg;
      }
      @property --progress-dash-animation {
        syntax: "*";
        inherits: false;
        initial-value: , progress-dash 3s ease-in-out infinite;
      }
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
      progress.loading-spinner:indeterminate {
        --_from: calc(90deg + var(--arc-start, 0deg));
        --_to: calc(90deg + var(--arc-end, 158deg));
        --size: 24px;
        --thickness: 2.5px;
        --spinner-color: ${fg};
        --track-color: ${border};
        --spinner-duration: 1.5s;
        --_used-spinner-duration: var(--spinner-duration);

        display: block;
        width: var(--size);
        height: var(--size);
        margin: 0 auto 12px;
        border-radius: 50%;
        appearance: none;
        background: conic-gradient(
            from var(--_from),
            var(--spinner-color) calc(var(--_to) - var(--_from)),
            transparent 0
          )
          var(--track-color);
        animation:
          progress-spin var(--_used-spinner-duration) linear infinite
          var(--progress-dash-animation, );
      }
      progress.loading-spinner:indeterminate::-webkit-progress-bar,
      progress.loading-spinner:indeterminate::-webkit-progress-value,
      progress.loading-spinner:indeterminate::-moz-progress-bar,
      progress.loading-spinner:indeterminate::slider-fill {
        display: none;
        background: none;
      }
      @supports (background-clip: border-area) {
        progress.loading-spinner:indeterminate {
          background-clip: border-area;
          border: var(--thickness) solid transparent;
          background-origin: border-box;
        }
      }
      @supports not (background-clip: border-area) {
        progress.loading-spinner:indeterminate {
          --clip-boundary: calc(100% - var(--thickness));
          mask-image: radial-gradient(
            farthest-side,
            transparent var(--clip-boundary),
            black var(--clip-boundary)
          );
          border: 0;
        }
      }
      @media (forced-colors: active) {
        progress.loading-spinner:indeterminate {
          forced-color-adjust: none;
          --spinner-color: CanvasText;
          --track-color: Canvas;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        progress.loading-spinner:indeterminate {
          --_used-spinner-duration: 6s;
          --progress-dash-animation: ;
          --arc-end: 158deg;
        }
      }
      @keyframes progress-spin {
        to {
          rotate: 1turn;
        }
      }
      @keyframes progress-dash {
        from {
          --arc-start: 0deg;
          --arc-end: 3deg;
        }
        50% {
          --arc-start: 100deg;
          --arc-end: 358deg;
        }
        to {
          --arc-start: 360deg;
          --arc-end: 363deg;
        }
      }
      h1 { font-size: 14px; font-weight: 600; margin: 0 0 6px; }
      p { font-size: 12.5px; color: ${muted}; margin: 0; line-height: 1.45; }
    </style>
  </head>
  <body>
    <main class="card">
      <progress aria-label="${escapeHtml(params.title)}" class="loading-spinner"></progress>
      <h1>${escapeHtml(params.title)}</h1>
      <p>${escapeHtml(params.message)}</p>
    </main>
  </body>
</html>`;
}
