import type { OnModuleDestroy } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { errorClassOf } from '../logging/error-class';
import { postgresErrorCode } from './postgres-errors';
import type { PostgresDatabase } from './postgres-unit-of-work';

/**
 * The only place that creates a PostgreSQL pool.
 *
 * `pg.Pool` connects lazily, so booting the API with a database that is down (or
 * absent, as in the unit tests) still works: the first query is what connects,
 * and `/health` keeps reporting `degraded` instead of the API refusing to start.
 *
 * The pool carries an `error` listener (S23, S34). `pg.Pool` is an `EventEmitter`
 * and emits `error` when an **idle** client loses its connection: PostgreSQL
 * stops, a network device drops the socket, an administrator terminates the
 * backend. Node rethrows an `error` event nobody listens to, so without this
 * listener the whole API process died with the database and never came back —
 * not even after PostgreSQL was up again. The listener reports the failure with
 * the class and the SQLSTATE and nothing else, and the pool keeps serving: the
 * broken client is already purged, so the next request opens a new connection.
 */

/** Connections per API process. The local install runs a single instance. */
const DEFAULT_MAX_CONNECTIONS = 10;
const DEFAULT_CONNECTION_TIMEOUT_MS = 5_000;

/**
 * What a pool failure reports. Deliberately not the driver message: it can carry
 * the connection string, the user or the statement (S6).
 */
export interface PoolErrorReport {
  readonly errorClass: string;
  /** SQLSTATE of the failure, when the server gave one (`57P01`, `08006`, …). */
  readonly databaseErrorCode?: string;
}

/** The safe report of a pool `error` event, ready to be logged. */
export function describePoolError(error: unknown): PoolErrorReport {
  const databaseErrorCode = postgresErrorCode(error);
  return {
    errorClass: errorClassOf(error),
    ...(databaseErrorCode !== undefined ? { databaseErrorCode } : {}),
  };
}

export interface PostgresConnectionOptions {
  readonly databaseUrl: string;
  readonly maxConnections?: number;
  /**
   * Where a pool failure goes. Optional so a bare connection (a script, a test)
   * still survives the event instead of crashing: without a reporter the event is
   * swallowed rather than unhandled.
   */
  readonly onPoolError?: (report: PoolErrorReport) => void;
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
    this.pool.on('error', (error: unknown) => {
      options.onPoolError?.(describePoolError(error));
    });
    this.database = drizzle(this.pool);
  }

  /** `app.close()` and a shutdown signal both end here, so no handle leaks. */
  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
