import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { env } from '../config/env.js';
import * as schema from './schema.js';

export type AppDatabase = NodePgDatabase<typeof schema>;

/** Manages the PostgreSQL connection pool, Drizzle ORM client, and startup migrations. */
@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);
  public readonly pool: Pool;
  public readonly db: AppDatabase;

  constructor() {
    this.pool = new Pool({
      connectionString: env.DATABASE_URL,
      max: 15,
    });
    this.db = drizzle(this.pool, { schema });
  }

  async onModuleInit(): Promise<void> {
    const currentDir = dirname(fileURLToPath(import.meta.url));
    const candidates = [
      resolve(currentDir, '../../drizzle'),
      resolve(process.cwd(), 'apps/api/drizzle'),
      resolve(process.cwd(), 'drizzle'),
    ];
    const migrationsFolder = candidates.find((candidate) => existsSync(candidate));
    if (!migrationsFolder) {
      this.logger.warn('No Drizzle migrations folder found; skipping auto-migrate.');
      return;
    }

    await migrate(this.db, { migrationsFolder });
    this.logger.log(`PostgreSQL migrations verified (${migrationsFolder})`);
  }

  async ping(): Promise<boolean> {
    try {
      await this.db.execute(sql`SELECT 1`);
      return true;
    } catch (error) {
      this.logger.warn(
        `Database health check failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
