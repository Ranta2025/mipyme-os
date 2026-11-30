import type { OnModuleDestroy } from '@nestjs/common';
import pg from 'pg';
import { errorClassOf } from '../logging/error-class';
import { postgresErrorCode } from './postgres-errors';

/**
 * The only place that creates a PostgreSQL pool.
 *
 * `pg.Pool` connects lazily, so booting the API with a database that is down (or
 * absent, as in the unit tests) still works: the first query is what connects,
 * and `/health` keeps reporting `degraded` instead of the API refusing to start.
 *
 * Every failure of a connection is handled here (S23, S34). `pg.Pool` and each
 * client are `EventEmitter`s, and Node rethrows an `error` event nobody listens to,
 * which took the whole API process down with the database — not even after
 * PostgreSQL was up again.
 *
 * The pool-level listener is **not enough**: `pg-pool` keeps its own listener on a
 * client only while that client is idle, and removes it when the client is checked
 * out, so a connection that dies between two statements of a transaction (the
 * server restarts, an administrator terminates the backend) emitted `error` with no
 * listener at all: 5 of 5 restarts under authenticated traffic, 3 of 3 kills during
 * logins, every one an unhandled `error` on a `Client`. Every client therefore gets
 * its own listener from the moment it connects, and the report carries the class
 * and the SQLSTATE and nothing else (the driver's message can hold the connection
 * string, the user or the statement, S6). The pool keeps serving: the broken client
 * is purged, and the next request opens a new connection.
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

  constructor(options: PostgresConnectionOptions) {
    this.pool = new pg.Pool({
      connectionString: options.databaseUrl,
      application_name: 'mipyme-os-api',
      max: options.maxConnections ?? DEFAULT_MAX_CONNECTIONS,
      connectionTimeoutMillis: DEFAULT_CONNECTION_TIMEOUT_MS,
    });

    // One report per failure, however many listeners see the same error: an error
    // of an idle client is seen by that client's listener and then re-emitted on
    // the pool by `pg-pool`.
    const reported = new WeakSet<object>();
    const report = (error: unknown): void => {
      if (typeof error === 'object' && error !== null) {
        if (reported.has(error)) {
          return;
        }
        reported.add(error);
      }
      options.onPoolError?.(describePoolError(error));
    };

    // From the moment it connects, before it can be checked out: `pg-pool` drops
    // its own listener on checkout.
    this.pool.on('connect', (client: pg.PoolClient) => {
      client.on('error', report);
    });
    // An idle client's failure reaches the pool through `pg-pool`; a caller that
    // emits on the pool directly (a test) is handled here too.
    this.pool.on('error', report);
  }

  /** `app.close()` and a shutdown signal both end here, so no handle leaks. */
  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
