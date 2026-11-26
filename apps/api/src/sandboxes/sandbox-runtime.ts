import {
  ConnectionConfig,
  Sandbox,
  SandboxManager as OpenSandboxClientManager,
} from '@alibaba-group/opensandbox';
import { env } from '../config/env.js';

export const SANDBOX_RUNTIME = Symbol('SANDBOX_RUNTIME');

/** Thin abstraction over `@alibaba-group/opensandbox` lifecycle operations for testing. */
export interface SandboxRuntimeClient {
  createSandbox(params: {
    image: string;
    metadata: Record<string, string>;
    readyTimeoutSeconds: number;
  }): Promise<Sandbox>;
  connectSandbox(params: {
    sandboxId: string;
    readyTimeoutSeconds: number;
  }): Promise<Sandbox>;
  killSandbox(sandboxId: string): Promise<void>;
  listSandboxIdsByMetadata?(metadata: Record<string, string>): Promise<string[]>;
  close(): Promise<void>;
}

/** Default production implementation backed by OpenSandbox HTTP + proxy transport. */
export function createOpenSandboxRuntimeClient(): SandboxRuntimeClient {
  const connectionConfig = new ConnectionConfig({
    domain: env.OPENSANDBOX_DOMAIN,
    apiKey: env.OPENSANDBOX_API_KEY || undefined,
    protocol: 'http',
    useServerProxy: true,
    requestTimeoutSeconds: 60,
  });

  const clientManager = OpenSandboxClientManager.create({
    connectionConfig,
  });

  return {
    createSandbox: (params) =>
      Sandbox.create({
        connectionConfig,
        image: params.image,
        timeoutSeconds: null,
        metadata: params.metadata,
        readyTimeoutSeconds: params.readyTimeoutSeconds,
      }),
    connectSandbox: (params) =>
      Sandbox.connect({
        connectionConfig,
        sandboxId: params.sandboxId,
        readyTimeoutSeconds: params.readyTimeoutSeconds,
      }),
    killSandbox: (sandboxId) => clientManager.killSandbox(sandboxId),
    listSandboxIdsByMetadata: async (metadata) => {
      const response = await clientManager.listSandboxInfos({
        states: ['RUNNING'],
        metadata,
        pageSize: 20,
      });
      return response.items.map((item) => item.id);
    },
    close: async () => {
      await clientManager.close().catch(() => undefined);
      await connectionConfig.closeTransport().catch(() => undefined);
    },
  };
}
