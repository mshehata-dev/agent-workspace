import { spawn } from 'node:child_process';
import { existsSync, watch } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = dirname(fileURLToPath(import.meta.url));
const apiRoot = resolve(currentDir, '..');
const sharedDistDir = resolve(apiRoot, '../../packages/shared/dist');
const tscBin = resolve(apiRoot, 'node_modules/.bin/tsc');

let serverChild = null;
let restarting = false;
let shuttingDown = false;

function stopServer() {
  return new Promise((resolveStop) => {
    if (!serverChild || serverChild.exitCode !== null) {
      serverChild = null;
      resolveStop();
      return;
    }

    const child = serverChild;
    const timeout = setTimeout(() => {
      if (child.exitCode === null) {
        child.kill('SIGKILL');
      }
    }, 3000);

    child.once('exit', () => {
      clearTimeout(timeout);
      if (serverChild === child) {
        serverChild = null;
      }
      resolveStop();
    });

    child.kill('SIGTERM');
  });
}

async function restartServer() {
  if (shuttingDown || restarting) return;
  restarting = true;
  try {
    await stopServer();
    if (shuttingDown) return;

    serverChild = spawn(process.execPath, ['dist/main.js'], {
      cwd: apiRoot,
      stdio: 'inherit',
      env: process.env,
    });

    serverChild.on('exit', (code, signal) => {
      if (!shuttingDown && code !== null && code !== 0 && signal !== 'SIGTERM') {
        console.error(`[api dev] server exited with code ${code}`);
      }
    });
  } finally {
    restarting = false;
  }
}

const tscChild = spawn(
  tscBin,
  ['-p', 'tsconfig.build.json', '--watch', '--preserveWatchOutput'],
  {
    cwd: apiRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env,
  },
);

let sharedRestartTimer = null;
const sharedWatcher = existsSync(sharedDistDir)
  ? watch(sharedDistDir, { persistent: false }, (_eventType, filename) => {
      if (!filename || !String(filename).endsWith('.js')) return;
      if (sharedRestartTimer) clearTimeout(sharedRestartTimer);
      sharedRestartTimer = setTimeout(() => {
        void restartServer();
      }, 250);
    })
  : null;

tscChild.stdout.on('data', (chunk) => {
  const text = chunk.toString();
  process.stdout.write(text);
  if (text.includes('Found 0 errors. Watching for file changes.')) {
    void restartServer();
  }
});

tscChild.stderr.on('data', (chunk) => {
  process.stderr.write(chunk);
});

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (sharedRestartTimer) clearTimeout(sharedRestartTimer);
  sharedWatcher?.close();
  await stopServer();
  if (tscChild.exitCode === null) {
    tscChild.kill(signal);
  }
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
