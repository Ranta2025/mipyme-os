import { describe, expect, it } from 'vitest';
import { PostgresConnection, type PoolErrorReport } from './postgres-connection';

/**
 * S23, S34: an unhandled database pool error must never crash the API.
 *
 * `pg.Pool` is an `EventEmitter` and emits `error` when an idle client loses its
 * connection (the server stops, a network device drops the socket, an
 * administrator terminates the backend). An `error` event with no listener is
 * rethrown by Node and takes the whole process down, so the pool needs one that
 * reports the failure with safe fields only.
 *
 * No database is needed: the pool connects lazily, and the test emits the event
 * the driver would emit.
 */

const DATABASE_URL = 'postgres://mipyme:clave@127.0.0.1:1/mipyme';

/** The driver error of a connection the server closed (`57P01`). */
function terminatedError(): Error {
  return Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' });
}

describe('PostgresConnection pool errors (S23, S34)', () => {
  it('survives an idle client error instead of letting it crash the process', async () => {
    const reports: PoolErrorReport[] = [];
    const connection = new PostgresConnection({
      databaseUrl: DATABASE_URL,
      onPoolError: (report) => reports.push(report),
    });

    try {
      // Without a listener this `emit` throws `Unhandled error` and the process
      // (or the test worker) dies with it.
      expect(() => connection.pool.emit('error', terminatedError(), {})).not.toThrow();

      expect(reports).toEqual([{ errorClass: 'Error', databaseErrorCode: '57P01' }]);
    } finally {
      await connection.onModuleDestroy();
    }
  });

  it('reports the class and the SQLSTATE, never the driver message (S6)', async () => {
    const reports: PoolErrorReport[] = [];
    const connection = new PostgresConnection({
      databaseUrl: DATABASE_URL,
      onPoolError: (report) => reports.push(report),
    });

    try {
      connection.pool.emit(
        'error',
        new Error('password authentication failed for user "mipyme_app"'),
        {},
      );

      expect(JSON.stringify(reports)).not.toContain('password authentication failed');
      expect(JSON.stringify(reports)).not.toContain('mipyme_app');
      // A Node system error code is not a SQLSTATE: it is not reported as one.
      connection.pool.emit(
        'error',
        Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' }),
        {},
      );

      expect(reports.at(-1)).toEqual({ errorClass: 'Error' });
    } finally {
      await connection.onModuleDestroy();
    }
  });

  it('swallows the event when no reporter is attached, so a boot without logging still lives', async () => {
    const connection = new PostgresConnection({ databaseUrl: DATABASE_URL });

    try {
      expect(() => connection.pool.emit('error', terminatedError(), {})).not.toThrow();
    } finally {
      await connection.onModuleDestroy();
    }
  });
});
