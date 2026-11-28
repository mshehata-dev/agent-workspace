import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { ConnectionConfig, Sandbox, SandboxManager } from '@alibaba-group/opensandbox';

const currentDir = dirname(fileURLToPath(import.meta.url));
const rootEnvPath = resolve(currentDir, '../../../.env');
if (existsSync(rootEnvPath)) {
  dotenv.config({ path: rootEnvPath });
}

const env = {
  OPENSANDBOX_DOMAIN: process.env.OPENSANDBOX_DOMAIN || 'localhost:8090',
  OPENSANDBOX_API_KEY: process.env.OPENSANDBOX_API_KEY || '',
  SANDBOX_IMAGE: process.env.SANDBOX_IMAGE || 'agent-workspace-sandbox:latest',
};

const iterations = Number(process.argv[2] ?? 3);

const connectionConfig = new ConnectionConfig({
  domain: env.OPENSANDBOX_DOMAIN,
  apiKey: env.OPENSANDBOX_API_KEY || undefined,
  protocol: 'http',
  useServerProxy: true,
  requestTimeoutSeconds: 60,
});

const manager = SandboxManager.create({ connectionConfig });
const createdIds = [];

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    runs: values,
    minMs: sorted[0] ?? 0,
    medianMs: sorted[Math.floor(sorted.length / 2)] ?? 0,
    maxMs: sorted[sorted.length - 1] ?? 0,
  };
}

try {
  const coldCreateMs = [];
  const warmClaimMs = [];
  const bridgeCheckMs = [];
  const reconnectMs = [];

  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    const sbx = await Sandbox.create({
      connectionConfig,
      image: env.SANDBOX_IMAGE,
      timeoutSeconds: null,
      metadata: { role: 'bench-tmp' },
      readyTimeoutSeconds: 60,
    });
    createdIds.push(sbx.id);
    coldCreateMs.push(Math.round(performance.now() - t0));

    const w0 = performance.now();
    await sbx.isHealthy();
    warmClaimMs.push(Math.round(performance.now() - w0));

    const b0 = performance.now();
    await sbx.commands.run(
      'ls /home/node/.ai-sdk-harness-prebake /workspace/.ai-sdk-harness/.bootstrap-* 2>/dev/null || true',
    );
    bridgeCheckMs.push(Math.round(performance.now() - b0));

    const r0 = performance.now();
    const reconnected = await Sandbox.connect({
      connectionConfig,
      sandboxId: sbx.id,
      readyTimeoutSeconds: 30,
    });
    await reconnected.isHealthy();
    reconnectMs.push(Math.round(performance.now() - r0));
    await reconnected.close().catch(() => undefined);

    await sbx.kill().catch(() => undefined);
    await sbx.close().catch(() => undefined);
  }

  console.log(
    JSON.stringify(
      {
        image: env.SANDBOX_IMAGE,
        opensandboxDomain: env.OPENSANDBOX_DOMAIN,
        iterations,
        coldCreate: stats(coldCreateMs),
        warmClaimHealthCheck: stats(warmClaimMs),
        bridgePrebakeCheck: stats(bridgeCheckMs),
        sandboxReconnect: stats(reconnectMs),
      },
      null,
      2,
    ),
  );
} finally {
  for (const id of createdIds) {
    await manager.killSandbox(id).catch(() => undefined);
  }
  await manager.close().catch(() => undefined);
  await connectionConfig.closeTransport().catch(() => undefined);
}
