import type { OnModuleDestroy } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type { PostgresDatabase } from './postgres-unit-of-work';

/**
 * The only place that creates a PostgreSQL pool.
 *
 * `pg.Pool` connects lazily, so booting the API with a database that is down (or
 * absent, as in the unit tests) still works: the first query is what connects,
 * and `/health` keeps reporting `degraded` instead of the API refusing to start.
 */

/** Connections per API process. The local install runs a single instance. */
const DEFAULT_MAX_CONNECTIONS = 10;
const DEFAULT_CONNECTION_TIMEOUT_MS = 5_000;

export interface PostgresConnectionOptions {
  readonly databaseUrl: string;
  readonly maxConnections?: number;
}

export class PostgresConnection implements OnModuleDestroy {
  readonly pool: pg.Pool;
  readonly database: PostgresDatabase;

  constructor(options: PostgresConnectionOptions) {
    this.pool = new pg.Pool({
      connectionString: options.databaseUrl,
      application_name: 'mipyme-os-api',
      max: options.maxConnections ?? DEFAULT_MAX_CONNECTIONS,
      connectionTimeoutMillis: DEFAULT_CONNECTION_TIMEOUT_MS,
    });
    this.database = drizzle(this.pool);
  }

  /** `app.close()` and a shutdown signal both end here, so no handle leaks. */
  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
