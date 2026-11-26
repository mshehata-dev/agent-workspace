import { posix } from 'node:path';
import type {
  Experimental_SandboxSession,
  FileUIPart,
  TextPart,
  UserContent,
  UserModelMessage,
} from 'ai';

const DATA_URL_RE = /^data:([^;,]+)?(?:;base64)?,(.*)$/s;

export type WritableSandboxSession = Pick<Experimental_SandboxSession, 'writeBinaryFile'>;

function sanitizeFilename(raw: string | undefined, fallbackExt: string): string {
  const base = posix.basename(raw || `attachment.${fallbackExt}`);
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleaned.length > 0 ? cleaned : `attachment.${fallbackExt}`;
}

function decodeDataUrl(url: string): { mediaType: string; bytes: Uint8Array } | null {
  const match = DATA_URL_RE.exec(url);
  if (!match) return null;
  const mediaType = match[1] || 'application/octet-stream';
  const payload = match[2] ?? '';
  const isBase64 = url.slice(0, url.indexOf(',')).includes(';base64');
  const bytes = isBase64
    ? Buffer.from(payload, 'base64')
    : Buffer.from(decodeURIComponent(payload), 'utf8');
  return { mediaType, bytes };
}

/**
 * Converts UI user message parts into a `UserModelMessage` accepted by `@ai-sdk/harness`.
 * Images remain inline; non-image attachments are materialized under
 * `/workspace/.attachments/` inside the sandbox and referenced by path.
 */
export async function prepareHarnessUserPrompt(params: {
  parts: unknown[];
  sandboxSession: WritableSandboxSession;
  workspaceDir: string;
  priorContextPrefix?: string;
}): Promise<UserModelMessage> {
  const content: Exclude<UserContent, string> = [];

  if (params.priorContextPrefix) {
    content.push({
      type: 'text',
      text: params.priorContextPrefix,
    } satisfies TextPart);
  }

  for (const rawPart of params.parts) {
    if (!rawPart || typeof rawPart !== 'object') continue;
    const part = rawPart as Record<string, unknown>;

    if (part['type'] === 'text' && typeof part['text'] === 'string') {
      if (part['text'].trim().length > 0) {
        content.push({ type: 'text', text: part['text'] });
      }
      continue;
    }

    if (part['type'] === 'file' && typeof part['url'] === 'string') {
      const filePart = part as unknown as FileUIPart;
      const mediaType = filePart.mediaType || 'application/octet-stream';

      if (mediaType.startsWith('image/')) {
        content.push({
          type: 'image',
          image: filePart.url,
          mediaType,
        });
        continue;
      }

      const decoded = decodeDataUrl(filePart.url);
      if (decoded) {
        const ext = mediaType.split('/')[1]?.split('+')[0] || 'bin';
        const safeName = sanitizeFilename(filePart.filename, ext);
        const destPath = posix.join(
          params.workspaceDir,
          '.attachments',
          `${Date.now()}-${safeName}`,
        );
        await params.sandboxSession.writeBinaryFile({
          path: destPath,
          content: decoded.bytes,
        });
        content.push({
          type: 'text',
          text: `[User attached file "${safeName}" (${mediaType}, ${decoded.bytes.byteLength} bytes) saved at ${destPath}. Inspect it with your file tools if relevant.]`,
        });
      }
    }
  }

  if (content.length === 0) {
    content.push({ type: 'text', text: 'Continue.' });
  }

  return {
    role: 'user',
    content,
  };
}
