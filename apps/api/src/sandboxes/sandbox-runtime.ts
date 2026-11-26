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
    chatId: string;
    readyTimeoutSeconds: number;
  }): Promise<Sandbox>;
  connectSandbox(params: {
    sandboxId: string;
    readyTimeoutSeconds: number;
  }): Promise<Sandbox>;
  killSandbox(sandboxId: string): Promise<void>;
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
        metadata: { chatId: params.chatId },
        readyTimeoutSeconds: params.readyTimeoutSeconds,
      }),
    connectSandbox: (params) =>
      Sandbox.connect({
        connectionConfig,
        sandboxId: params.sandboxId,
        readyTimeoutSeconds: params.readyTimeoutSeconds,
      }),
    killSandbox: (sandboxId) => clientManager.killSandbox(sandboxId),
    close: async () => {
      await clientManager.close().catch(() => undefined);
      await connectionConfig.closeTransport().catch(() => undefined);
    },
  };
}
