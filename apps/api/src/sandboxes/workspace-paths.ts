import { BadRequestException } from '@nestjs/common';
import { posix } from 'node:path';
import type { WorkspaceFileContentDto } from '@agent-workspace/shared';

export const MAX_VIEWER_BYTES = 512 * 1024;
const BINARY_SAMPLE_BYTES = 8192;

/**
 * Resolves a caller-supplied relative path safely within `rootDir`, rejecting
 * any attempt to traverse outside the sandbox workspace directory.
 */
export function sanitizeWorkspacePath(
  rootDir: string,
  requestedPath: string,
): { absolutePath: string; relativePath: string } {
  const normalizedRoot = posix.normalize(rootDir);
  const trimmed = requestedPath.trim().replace(/^\/+/, '');
  if (!trimmed) {
    throw new BadRequestException('File path is required');
  }

  const resolved = posix.normalize(posix.resolve(normalizedRoot, trimmed));
  if (resolved === normalizedRoot || !resolved.startsWith(`${normalizedRoot}/`)) {
    throw new BadRequestException('File path escapes workspace root');
  }

  return {
    absolutePath: resolved,
    relativePath: posix.relative(normalizedRoot, resolved),
  };
}

/** Detects NUL-byte binary files and decodes UTF-8 preview content up to `maxBytes`. */
export function decodeWorkspaceFileContent(
  relativePath: string,
  bytes: Uint8Array,
  maxBytes = MAX_VIEWER_BYTES,
): WorkspaceFileContentDto {
  const sampleLength = Math.min(bytes.length, BINARY_SAMPLE_BYTES);
  for (let i = 0; i < sampleLength; i++) {
    if (bytes[i] === 0) {
      return {
        path: relativePath,
        content: '',
        size: bytes.length,
        isBinary: true,
      };
    }
  }

  const truncated = bytes.length > maxBytes;
  const slice = truncated ? bytes.subarray(0, maxBytes) : bytes;
  const decoded = new TextDecoder('utf-8', { fatal: false }).decode(slice);

  return {
    path: relativePath,
    content: truncated ? `${decoded}\n\n... [truncated at ${maxBytes} bytes]` : decoded,
    size: bytes.length,
    isBinary: false,
  };
}
