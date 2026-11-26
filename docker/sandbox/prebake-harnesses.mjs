import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { createHarnessSandboxTemplate } from '@ai-sdk/harness/agent';
import { createClaudeCode } from '@ai-sdk/harness-claude-code';
import { createOpenCode } from '@ai-sdk/harness-opencode';

const DEFAULT_WORKDIR = process.env.SANDBOX_WORKSPACE_DIR || '/workspace';

const localSession = {
  defaultWorkingDirectory: DEFAULT_WORKDIR,
  async readTextFile({ path }) {
    try {
      return await readFile(path, 'utf8');
    } catch (error) {
      if (error && typeof error === 'object' && error.code === 'ENOENT') {
        return null;
      }
      throw error;
    }
  },
  async writeTextFile({ path, content }) {
    await mkdir(posix.dirname(path), { recursive: true });
    await writeFile(path, content, 'utf8');
  },
  async run({ command, workingDirectory, env }) {
    return await new Promise((resolve, reject) => {
      const child = spawn('/bin/sh', ['-c', command], {
        cwd: workingDirectory || DEFAULT_WORKDIR,
        env: { ...process.env, ...(env || {}) },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
      });
      child.on('error', reject);
      child.on('close', (code) => {
        resolve({ exitCode: code ?? 1, stdout, stderr });
      });
    });
  },
};

const template = await createHarnessSandboxTemplate({
  harnesses: [createClaudeCode(), createOpenCode()],
  sandboxConfig: { workDir: '.' },
});

if (!template) {
  throw new Error('createHarnessSandboxTemplate returned undefined');
}

console.log(`[prebake] Preparing harness template identity=${template.identity}...`);
await template.prepare({ session: localSession });
console.log('[prebake] Completed claude-code and opencode harness bootstrap.');
