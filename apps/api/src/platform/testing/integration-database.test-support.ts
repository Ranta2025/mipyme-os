import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { PostgresUnitOfWork } from '../database/postgres-unit-of-work';
import { applyMigrations, defaultMigrationsFolder } from '../database/apply-migrations';
import { applyApplicationRole, type ApplicationRoleReport } from '../database/application-role';

/**
 * Real PostgreSQL for the integration suite: locks, rollback and isolation only
 * exist in the server, so a fake cannot prove them.
 *
 * Every run creates its own throwaway schema (`it_<random>`) and drops it in
 * teardown, so the suite never touches data that is not its own, and two runs
 * cannot see each other's rows.
 *
 * Since S24 the run also creates its own **limited login role**: the application
 * the suite boots connects with that role, not with the owner, so every e2e test
 * exercises the real privilege surface of the deployment. The migrations and the
 * harness's own SQL keep using the owner connection, exactly like the Compose
 * `migrate` service does. Teardown drops the schema and the role.
 *
 * `INTEGRATION_DATABASE_URL` overrides the target. The default is the disposable
 * local database: credentials are the same defaults as `compose.yaml`, and the
 * port belongs to the throwaway container the README documents (`npm run
 * db:test:up` is not required; see «Pruebas de integración»). Creating the role
 * needs `CREATEROLE` on that database, which the documented credentials have.
 */
export const DEFAULT_INTEGRATION_DATABASE_URL = 'postgres://mipyme:mipyme@127.0.0.1:55433/mipyme';

/** Deadline for the server to report a lock wait; a hang is a failure, not a wait. */
const LOCK_WAIT_DEADLINE_MS = 5_000;
const LOCK_WAIT_POLL_MS = 10;

export function integrationDatabaseUrl(): string {
  return (
    process.env['INTEGRATION_DATABASE_URL'] ??
    process.env['DATABASE_URL'] ??
    DEFAULT_INTEGRATION_DATABASE_URL
  );
}

/** Host, port and database without the password, safe to print in a failure. */
function describeTarget(databaseUrl: string): string {
  try {
    const url = new URL(databaseUrl);
    const database = url.pathname.replace(/^\//u, '');
    return `${url.hostname}:${url.port}/${database}`;
  } catch {
    return 'DATABASE_URL inválida';
  }
}

export interface IntegrationDatabase {
  readonly schema: string;
  /** Schema-qualified probe table owned by this run. */
  readonly table: string;
  /** Limited login role the booted application connects with (S24). */
  readonly applicationRole: string;
  /**
   * The same database with this run's schema first in `search_path` and the
   * limited role's credentials: what the application must be booted with.
   */
  readonly databaseUrl: string;
  /** The owner of the schema: the migrations and the harness's own SQL. */
  readonly ownerDatabaseUrl: string;
  readonly unitOfWork: PostgresUnitOfWork;
  /** Runs a statement outside any unit of work, as the owner, on a pooled connection. */
  query<Row extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<pg.QueryResult<Row>>;
  /**
   * Applies the versioned SQL migrations inside this run's schema and reconciles
   * the application role, in that order: the same two steps the Compose `migrate`
   * service runs (S9, S24).
   */
  migrate(): Promise<void>;
  /** Creates or updates the limited role and re-applies its grants (S24). */
  provisionApplicationRole(): Promise<ApplicationRoleReport>;
  /** Waits until the server reports a session of this run blocked on a lock. */
  waitForLockWait(): Promise<void>;
  close(): Promise<void>;
}

/** Adds this run's schema to the connection's `search_path`, keeping the rest. */
function scopedDatabaseUrl(databaseUrl: string, schema: string): string {
  const url = new URL(databaseUrl);
  url.searchParams.set('options', `-c search_path=${schema},public`);
  return url.toString();
}

/** The same URL with the credentials of the limited role (S24). */
function withCredentials(databaseUrl: string, role: string, password: string): string {
  const url = new URL(databaseUrl);
  url.username = role;
  url.password = password;
  return url.toString();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function startIntegrationDatabase(): Promise<IntegrationDatabase> {
  const databaseUrl = integrationDatabaseUrl();
  const schema = `it_${randomBytes(6).toString('hex')}`;
  const scopedUrl = scopedDatabaseUrl(databaseUrl, schema);
  // The application role of this run: a random name (two runs must not fight for
  // it) and a random password that is never printed.
  const applicationRole = `it_app_${randomBytes(6).toString('hex')}`;
  const applicationPassword = randomBytes(18).toString('base64url');
  const pool = new pg.Pool({ connectionString: scopedUrl, max: 4, connectionTimeoutMillis: 5_000 });

  try {
    await pool.query('select 1');
  } catch (error) {
    await pool.end().catch(() => undefined);
    throw new Error(
      `No hay PostgreSQL en ${describeTarget(databaseUrl)}. Las pruebas de integración necesitan ` +
        `una base real; ver «Pruebas de integración» en el README.`,
      { cause: error },
    );
  }

  const table = `"${schema}".uow_probe`;

  await pool.query(`create schema "${schema}"`);
  await pool.query(
    `create table ${table} (id integer primary key, balance numeric(24,8) not null, note text)`,
  );
  await pool.query(`insert into ${table} (id, balance) values (1, 100.00000000)`);

  const database = drizzle(pool);

  return {
    schema,
    table,
    applicationRole,
    databaseUrl: withCredentials(scopedUrl, applicationRole, applicationPassword),
    ownerDatabaseUrl: scopedUrl,
    unitOfWork: new PostgresUnitOfWork(database),
    query: async <Row extends pg.QueryResultRow = pg.QueryResultRow>(
      text: string,
      values: readonly unknown[] = [],
    ) => await pool.query<Row>(text, [...values]),
    migrate: async () => {
      await applyMigrations({
        databaseUrl: scopedUrl,
        migrationsFolder: defaultMigrationsFolder(),
        migrationsSchema: schema,
      });
      // After the SQL, so the grants cover the tables it just created; the same
      // order as the Compose `migrate` service.
      await applyApplicationRole({
        adminDatabaseUrl: scopedUrl,
        role: applicationRole,
        password: applicationPassword,
        schema,
      });
    },
    provisionApplicationRole: async () =>
      await applyApplicationRole({
        adminDatabaseUrl: scopedUrl,
        role: applicationRole,
        password: applicationPassword,
        schema,
      }),
    waitForLockWait: async () => {
      const deadline = Date.now() + LOCK_WAIT_DEADLINE_MS;
      while (Date.now() < deadline) {
        const waiting = await pool.query<{ waiting: number }>(
          `select count(*)::int as waiting
             from pg_stat_activity
            where datname = current_database()
              and wait_event_type = 'Lock'
              and query like $1`,
          [`%${schema}%`],
        );
        if ((waiting.rows[0]?.waiting ?? 0) > 0) {
          return;
        }
        await sleep(LOCK_WAIT_POLL_MS);
      }
      throw new Error(
        `La segunda transacción nunca quedó esperando un bloqueo sobre ${table} (${LOCK_WAIT_DEADLINE_MS} ms).`,
      );
    },
    close: async () => {
      await pool.query(`drop schema "${schema}" cascade`).catch(() => undefined);
      // The role belongs to this run: drop its grants and the role itself, so a
      // suite run does not leave logins behind. A server that does not allow it
      // (the harness user is not a superuser) leaves the role; it grants nothing.
      await pool.query(`drop owned by "${applicationRole}"`).catch(() => undefined);
      await pool.query(`drop role "${applicationRole}"`).catch(() => undefined);
      await pool.end();
    },
  };
}

/** Runs `text` inside the ambient transaction of the unit of work. */
export async function runInTransaction<Row extends pg.QueryResultRow = pg.QueryResultRow>(
  unitOfWork: PostgresUnitOfWork,
  text: string,
): Promise<pg.QueryResult<Row>> {
  return (await unitOfWork.currentTransaction().execute(sql.raw(text))) as pg.QueryResult<Row>;
}

export interface TransactionIdentity {
  readonly transactionId: string;
  readonly backendPid: number;
}

/** Identifies the transaction and the connection the current scope runs on. */
export async function transactionIdentity(
  unitOfWork: PostgresUnitOfWork,
): Promise<TransactionIdentity> {
  const result = await runInTransaction<{ transaction_id: string; backend_pid: number }>(
    unitOfWork,
    'select txid_current()::text as transaction_id, pg_backend_pid()::int as backend_pid',
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('txid_current() no devolvió fila');
  }
  return { transactionId: row.transaction_id, backendPid: row.backend_pid };
}

/**
 * PostgreSQL error code of a drizzle failure (`cause.code`, e.g. `55P03`).
 *
 * Re-exported from the platform module, which is where the application reads it:
 * the same helper feeds the `databaseErrorCode` of the 500 logs (S24), so a test
 * and the API agree on what a SQLSTATE is.
 */
export { postgresErrorCode } from '../database/postgres-errors';
