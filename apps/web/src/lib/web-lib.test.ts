import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient, buildPreviewUrl, resolveApiOrigin } from './api';
import {
  formatCompactTokens,
  formatCostUsd,
  formatDisplayPath,
  formatDurationMs,
  formatFileSize,
  formatSandboxStatusLabel,
  formatToolDisplay,
  formatTreeNodeName,
  sanitizeToolPayload,
  sanitizeUserError,
  stripWorkspaceRoot,
} from './humanize';

describe('Web API client helpers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('builds same-site preview URLs with theme & refresh cache-busting params', () => {
    expect(
      resolveApiOrigin({
        protocol: 'http:',
        hostname: '127.0.0.1',
        port: '5173',
      }),
    ).toBe('http://127.0.0.1:3005');

    expect(
      buildPreviewUrl({
        chatId: 'chat-123',
        origin: 'http://localhost:3005',
        refreshTick: 2,
        theme: 'dark',
      }),
    ).toBe('http://localhost:3005/api/chats/chat-123/preview/?_t=2&__aw_theme=dark');
  });

  it('unwraps sandbox, reset, and files response envelopes cleanly', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ sandbox: { id: 's1', status: 'ready' } }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ sandbox: { id: 's2', status: 'creating' } }), {
          status: 201,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ files: [{ name: 'app.ts', path: 'app.ts', type: 'file' }] }), {
          status: 200,
        }),
      );

    const status = await apiClient.getSandboxStatus('c1');
    expect(status).toEqual({ id: 's1', status: 'ready' });
    expect(fetchSpy.mock.calls[0]?.[0]).toBe('/api/chats/c1/sandbox');

    const reset = await apiClient.resetSandbox('c1');
    expect(reset).toEqual({ id: 's2', status: 'creating' });
    expect(fetchSpy.mock.calls[1]?.[0]).toBe('/api/chats/c1/sandbox/reset');

    const files = await apiClient.listWorkspaceFiles('c1');
    expect(files).toHaveLength(1);
    expect(fetchSpy.mock.calls[2]?.[0]).toBe('/api/chats/c1/files');
  });
});

describe('Human-friendly formatters & sanitizers', () => {
  it('cleans internal /workspace paths and attachment timestamps', () => {
    expect(stripWorkspaceRoot('/workspace')).toBe('project root');
    expect(stripWorkspaceRoot('/workspace/src/App.tsx')).toBe('src/App.tsx');
    expect(formatDisplayPath('/workspace/.attachments/1795649082987-spec.pdf')).toBe(
      'spec.pdf',
    );
    expect(formatTreeNodeName('.attachments', '.attachments')).toBe('Uploads');
    expect(formatTreeNodeName('1795649082987-data.json', '.attachments/1795649082987-data.json')).toBe(
      'data.json',
    );
  });

  it('formats sizes, tokens, USD costs, and sandbox badges concisely', () => {
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(2048)).toBe('2.0 KB');
    expect(formatCompactTokens(840)).toBe('840');
    expect(formatCompactTokens(1450)).toBe('1.5k');
    expect(formatCompactTokens(42000)).toBe('42k');
    expect(formatCostUsd(0.0042)).toBe('$0.0042');
    expect(formatCostUsd(0.1413)).toBe('$0.14');
    expect(formatDurationMs(420)).toBe('<1s');
    expect(formatDurationMs(12_400)).toBe('12s');
    expect(formatDurationMs(72_000)).toBe('1m 12s');
    expect(formatSandboxStatusLabel('error')).toBe('Needs reset');
    expect(formatSandboxStatusLabel('warm')).toBe('Preparing');
  });

  it('sanitizes internal URLs/errors and truncates binary tool payloads', () => {
    expect(
      sanitizeUserError('Failed loading /api/chats/11111111-1111-4111-8111-111111111111/preview/ from /workspace/app.tsx'),
    ).toBe('Failed loading live preview from app.tsx');

    expect(sanitizeUserError('turn is already running (409)')).toContain('Stop first');

    const largeB64 = 'A'.repeat(600);
    const cleaned = sanitizeToolPayload({
      base64: largeB64,
      command: 'nohup python3 -m http.server 8080 --bind 0.0.0.0 >/tmp/server.log 2>&1 &',
      stdout: 'Serving on http://127.0.0.1:8080 ok',
      stderr: '',
      isImage: false,
      interrupted: false,
      nested: { path: '/workspace/.attachments/1795649082987-img.png' },
    }) as Record<string, unknown>;

    expect(cleaned.base64).toContain('[binary data omitted');
    expect(cleaned.action).toBe('Start live preview');
    expect(cleaned.command).toBeUndefined();
    expect(cleaned.isImage).toBeUndefined();
    expect(cleaned.interrupted).toBeUndefined();
    expect(cleaned.stderr).toBeUndefined();
    expect(String(cleaned.stdout)).not.toMatch(/8080|127\.0\.0\.1|0\.0\.0\.0/);
    expect((cleaned.nested as { path: string }).path).toBe('img.png');
  });

  it('maps internal agent tool calls to readable present/past action headers without exposing commands or ports', () => {
    expect(
      formatToolDisplay('bash', { command: 'cd . && pnpm dev --host 0.0.0.0 --port 8080 2>/dev/null' }, 'input-available'),
    ).toEqual({
      title: 'Working',
      subtitle: 'Start live preview',
      kind: 'run',
    });

    expect(
      formatToolDisplay('write_file', { file_path: '/workspace/index.html' }, 'output-available'),
    ).toEqual({
      title: 'Write',
      subtitle: 'index.html',
      kind: 'write',
    });
  });
});

describe('sanitizeUserError transient backend HTTP and network errors', () => {
  it('hides raw Request failed (502) and fetch errors behind calm user copy', () => {
    const gatewayMsg = sanitizeUserError('Request failed (502)');
    expect(gatewayMsg).not.toContain('502');
    expect(gatewayMsg).toContain('temporary issue');

    const networkMsg = sanitizeUserError('Failed to fetch');
    expect(networkMsg).toContain('temporary issue');

    const payloadMsg = sanitizeUserError(
      '{"statusCode":413,"message":"request entity too large"}',
    );
    expect(payloadMsg).not.toContain('413');
    expect(payloadMsg).not.toContain('{');
    expect(payloadMsg).toContain('too large');
  });
});
