import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

export const EnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3005),
  WEB_ORIGIN: z.string().default('http://localhost:5173'),
  DATABASE_URL: z
    .string()
    .min(1)
    .default('postgresql://postgres:postgres@localhost:5433/agent_workspace'),
  REDIS_URL: z.string().min(1).default('redis://localhost:6380'),
  OPENSANDBOX_DOMAIN: z.string().min(1).default('localhost:8090'),
  OPENSANDBOX_API_KEY: z.string().optional().default(''),
  SANDBOX_IMAGE: z.string().min(1).default('agent-workspace-sandbox:latest'),
  SANDBOX_WORKSPACE_DIR: z.string().min(1).default('/workspace'),
  SANDBOX_DEV_PORT: z.coerce.number().int().positive().default(8080),
  SANDBOX_WARM_POOL_SIZE: z.coerce.number().int().min(0).max(5).default(1),
  SANDBOX_IDLE_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(900),
  ANTHROPIC_API_KEY: z.string().optional().default(''),
});

export type AppEnv = z.infer<typeof EnvSchema>;

/** Validates environment variables cleanly for runtime and unit tests. */
export function parseEnv(raw: NodeJS.ProcessEnv): AppEnv {
  return EnvSchema.parse(raw);
}

function loadDotenvFile(): void {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const envCandidates = [
    resolve(process.cwd(), '.env'),
    resolve(process.cwd(), '../../.env'),
    resolve(currentDir, '../../../../.env'),
    resolve(currentDir, '../../../.env'),
  ];

  for (const candidate of envCandidates) {
    if (existsSync(candidate)) {
      dotenv.config({ path: candidate });
      break;
    }
  }
}

loadDotenvFile();
export const env: AppEnv = parseEnv(process.env);
