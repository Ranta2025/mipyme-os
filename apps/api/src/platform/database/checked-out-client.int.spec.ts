import { IDENTITY_PATHS } from '@mipyme-os/contracts';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  bootTestApp,
  getJson,
  testConfig,
  type TestApp,
} from '../testing/app-harness.test-support';
import {
  type IntegrationDatabase,
  startIntegrationDatabase,
} from '../testing/integration-database.test-support';
import { PostgresConnection, type PoolErrorReport } from './postgres-connection';
import { PostgresUnitOfWork } from './postgres-unit-of-work';

/**
 * S23, S34: a connection that dies while a unit of work holds it — PostgreSQL is
 * stopped, restarted or kills the backend — must fail that unit and nothing else.
 *
 * `pg-pool` keeps its own `error` listener on a client only while the client is
 * **idle**: checking it out removes the listener and puts it back on release. So a
 * client that dies *between two statements* of a transaction emits `error` with no
 * listener, Node rethrows it, and the whole API process dies with the database —
 * 5 of 5 restarts of PostgreSQL under authenticated traffic, 3 of 3 kills during
 * logins. The pool-level listener is not enough: it never sees the event.
 *
 * The second half is the same story from the pool's bookkeeping: drizzle runs
 * `begin` **before** the `try` that releases the client, so a connection that dies
 * at exactly that moment is never given back and the slot is lost for good. Ten of
 * those and the API answers 500 to everyone until it is restarted.
 */

let database: IntegrationDatabase | undefined;
let connection: PostgresConnection | undefined;
let app: TestApp | undefined;
const uncaught: unknown[] = [];

function onUncaught(error: unknown): void {
  uncaught.push(error);
}

beforeEach(async () => {
  database = await startIntegrationDatabase();
  await database.migrate();
  uncaught.length = 0;
  // An `error` event nobody listens to becomes an uncaught exception: catching it
  // here is what turns "the process died" into a readable failure.
  process.on('uncaughtException', onUncaught);
});

afterEach(async () => {
  process.off('uncaughtException', onUncaught);
  await app?.close();
  await connection?.onModuleDestroy();
  await database?.close();
  app = undefined;
  connection = undefined;
  database = undefined;
});

function db(): IntegrationDatabase {
  if (database === undefined) {
    throw new Error('la base de integración no está levantada');
  }
  return database;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Resolves with the settled outcome, or with `timeout` when it never settles: a
 * crash hangs the unit instead of failing it, and that must be reported here.
 */
async function settledWithin<T>(
  promise: Promise<T>,
  ms: number,
): Promise<
  | { readonly status: 'resolved'; readonly value: T }
  | { readonly status: 'rejected'; readonly error: unknown }
  | 'timeout'
> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), ms);
    timer.unref();
  });
  const settled = promise.then(
    (value) => ({ status: 'resolved' as const, value }),
    (error: unknown) => ({ status: 'rejected' as const, error }),
  );
  try {
    return await Promise.race([settled, deadline]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

describe('a checked-out connection that dies (S34)', () => {
  it('reports it with safe fields, fails its unit and keeps the pool serving', async () => {
    const reports: PoolErrorReport[] = [];
    connection = new PostgresConnection({
      databaseUrl: db().databaseUrl,
      onPoolError: (report) => reports.push(report),
    });
    const unitOfWork = new PostgresUnitOfWork(connection.pool);

    const outcome = await settledWithin(
      unitOfWork.run(async () => {
        const result = await unitOfWork
          .currentTransaction()
          .execute(sql`select pg_backend_pid()::int as pid`);
        const pid = (result.rows[0] as { pid: number }).pid;
        // The server terminates the backend of the unit, between two statements.
        await db().query('select pg_terminate_backend($1)', [pid]);
        // `pg` notices the closed socket on the next turn, with no statement in
        // flight: that empty-handed `error` is the one that used to kill the API.
        await sleep(300);
        await unitOfWork.currentTransaction().execute(sql`select 1`);
        return 'served';
      }),
      10_000,
    );

    // The unit fails: a write cannot be confirmed on a connection that died.
    expect(outcome === 'timeout' ? 'la unidad quedó colgada' : outcome.status).toBe('rejected');
    // And nothing escaped as an uncaught exception.
    expect(uncaught).toEqual([]);

    // What is reported is the class and the SQLSTATE, never the driver's text:
    // it carries the connection string, the user and the statement (S6).
    expect(reports.length).toBeGreaterThan(0);
    for (const report of reports) {
      // Only the two safe fields exist; a checked-out client's death carries no
      // SQLSTATE, so the code is absent instead of being invented.
      for (const key of Object.keys(report)) {
        expect(['errorClass', 'databaseErrorCode']).toContain(key);
      }
      expect(typeof report.errorClass).toBe('string');
      const serialized = JSON.stringify(report);
      for (const leak of ['Connection terminated', 'postgres://', 'password', 'select']) {
        expect(serialized, leak).not.toContain(leak);
      }
    }

    // The pool keeps serving: the broken client was purged and the next unit
    // opens a new connection, with no restart.
    const served = await settledWithin(
      unitOfWork.run(
        async () =>
          (await unitOfWork.currentTransaction().execute(sql`select 1 as one`)).rows[0] as {
            one: number;
          },
      ),
      10_000,
    );
    expect(served).toEqual({ status: 'resolved', value: { one: 1 } });
  }, 30_000);

  it('gives the pool slot back when `begin` fails, so the API keeps serving (S23)', async () => {
    app = await bootTestApp(testConfig({ databaseUrl: db().databaseUrl, logLevel: 'error' }));
    const poolConnection = app.app.get(PostgresConnection);
    const poolSize = poolConnection.pool.options.max;

    // Closing the client as the pool hands it out makes `begin` fail, which is
    // what a connection that dies exactly there looks like to drizzle.
    let killed = 0;
    const kill = (client: pg.PoolClient): void => {
      killed += 1;
      void client.end();
    };
    poolConnection.pool.on('acquire', kill);
    try {
      for (let attempt = 0; attempt < poolSize; attempt += 1) {
        const response = await getJson(`${app.baseUrl}${IDENTITY_PATHS.setupStatus}`);
        expect(response.status, `intento ${attempt}`).toBe(500);
      }
    } finally {
      poolConnection.pool.off('acquire', kill);
    }
    expect(killed).toBe(poolSize);

    // One failure per connection of the pool. A slot that was never given back
    // leaves this request waiting for a connection and answering 500 (or hanging)
    // until the API is restarted.
    const after = await getJson(`${app.baseUrl}${IDENTITY_PATHS.setupStatus}`);
    expect(after.status).toBe(200);
    expect(after.body).toMatchObject({ setupRequired: true });
  }, 30_000);
});
