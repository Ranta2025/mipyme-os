import { IDENTITY_PATHS } from '@mipyme-os/contracts';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bootTestApp, getJson, testConfig, type TestApp } from '../testing/app-harness.test-support';
import {
  type IntegrationDatabase,
  startIntegrationDatabase,
} from '../testing/integration-database.test-support';
import { postgresErrorCode } from './postgres-errors';

/**
 * S24 against a real PostgreSQL: the API connects with a login role that owns
 * nothing and has only the privileges the application uses.
 *
 * The proofs are the server's catalog answers plus real statements issued with
 * the limited role, because "cannot alter the triggers" is a permission, not a
 * convention: only the owner of a table may `ALTER TABLE … DISABLE TRIGGER`, and
 * only a role with `CREATE` on the schema can create an object in it.
 *
 * `startIntegrationDatabase` provisions the role for every run (see
 * `integration-database.test-support.ts`) and `migrate()` reconciles it after the
 * migrations, exactly like the Compose `migrate` service does.
 */

const ALL_TABLE_PRIVILEGES = [
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'TRUNCATE',
  'REFERENCES',
  'TRIGGER',
] as const;

/** What the application is allowed to do, table by table (S24). */
const EXPECTED_PRIVILEGES: Readonly<Record<string, readonly string[]>> = {
  business: ['SELECT', 'INSERT'],
  branch: ['SELECT', 'INSERT', 'UPDATE'],
  identity_user: ['SELECT', 'INSERT', 'UPDATE'],
  identity_session: ['SELECT', 'INSERT', 'UPDATE'],
  identity_audit_log: ['SELECT', 'INSERT'],
};

let database: IntegrationDatabase | undefined;
let app: TestApp | undefined;

beforeEach(async () => {
  database = await startIntegrationDatabase();
  await database.migrate();
});

afterEach(async () => {
  await app?.close();
  await database?.close();
  app = undefined;
  database = undefined;
});

function db(): IntegrationDatabase {
  if (database === undefined) {
    throw new Error('la base de integración no está levantada');
  }
  return database;
}

/** Runs `work` on a client of `databaseUrl`; the API role answers for itself. */
async function withClient<T>(
  databaseUrl: string,
  work: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5_000 });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** SQLSTATE of the expected failure; `undefined` means the statement succeeded. */
async function failureCode(statement: Promise<unknown>): Promise<string | undefined> {
  try {
    await statement;
    return undefined;
  } catch (error) {
    return postgresErrorCode(error);
  }
}

describe('application database role (S24)', () => {
  it('is a plain login role: not a superuser and with no role-creation powers', async () => {
    const role = db().applicationRole;

    const result = await db().query<{
      rolsuper: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
      rolreplication: boolean;
      rolbypassrls: boolean;
      rolcanlogin: boolean;
    }>(
      `select rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolcanlogin
         from pg_roles where rolname = $1`,
      [role],
    );

    expect(result.rows[0]).toEqual({
      rolsuper: false,
      rolcreatedb: false,
      rolcreaterole: false,
      rolreplication: false,
      rolbypassrls: false,
      rolcanlogin: true,
    });
  });

  it('owns no table anywhere, so the triggers and the tables stay the owner’s', async () => {
    const owned = await db().query<{ total: number }>(
      `select count(*)::int as total
         from pg_class c
        where c.relkind in ('r', 'p')
          and pg_get_userbyid(c.relowner) = $1`,
      [db().applicationRole],
    );

    expect(owned.rows[0]?.total).toBe(0);
    // And the tables of this run belong to the migration role, not to the API.
    const identityOwners = await db().query<{ owner: string }>(
      `select distinct pg_get_userbyid(c.relowner) as owner
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = $1 and c.relname = 'identity_audit_log'`,
      [db().schema],
    );
    expect(identityOwners.rows.map((row) => row.owner)).not.toContain(db().applicationRole);
  });

  it('cannot create objects in the schema', async () => {
    const canCreate = await db().query<{ allowed: boolean }>(
      'select has_schema_privilege($1::text, $2::text, \'CREATE\') as allowed',
      [db().applicationRole, db().schema],
    );
    expect(canCreate.rows[0]?.allowed).toBe(false);

    const code = await withClient(
      db().databaseUrl,
      async (client) =>
        await failureCode(
          client.query(`create table "${db().schema}".app_probe (id integer primary key)`),
        ),
    );

    // `42501`: permission denied for schema.
    expect(code).toBe('42501');
  });

  it('cannot alter or disable the append-only triggers', async () => {
    const code = await withClient(
      db().databaseUrl,
      async (client) =>
        await failureCode(
          client.query(
            `alter table "${db().schema}".identity_audit_log disable trigger identity_audit_log_no_update`,
          ),
        ),
    );

    // Only the owner of the table may touch its triggers: `42501`.
    expect(code).toBe('42501');
  });

  it('cannot drop the append-only triggers either', async () => {
    const code = await withClient(
      db().databaseUrl,
      async (client) =>
        await failureCode(
          client.query(
            `drop trigger identity_audit_log_no_delete on "${db().schema}".identity_audit_log`,
          ),
        ),
    );

    expect(code).toBe('42501');
  });

  it('holds exactly the privileges the application uses, table by table', async () => {
    const role = db().applicationRole;

    for (const [table, expected] of Object.entries(EXPECTED_PRIVILEGES)) {
      const held = await db().query(
        `select privilege
           from unnest($1::text[]) as privilege
          where has_table_privilege($2::text, format('%I.%I', $3::text, $4::text), privilege)
          order by privilege`,
        [ALL_TABLE_PRIVILEGES, role, db().schema, table],
      );
      expect(held.rows.map((row) => (row as { privilege: string }).privilege), table).toEqual(
        [...expected].sort(),
      );
    }
  });

  it('leaves the migrator journal out of reach', async () => {
    const held = await db().query<{ allowed: boolean }>(
      `select has_table_privilege($1::text, format('%I.%I', $2::text, '__drizzle_migrations'), 'SELECT') as allowed`,
      [db().applicationRole, db().schema],
    );

    expect(held.rows[0]?.allowed).toBe(false);
  });

  it('on the audit trail it can append and read, and nothing else (S7, S24)', async () => {
    const schema = db().schema;

    const code = await withClient(db().databaseUrl, async (client) => {
      await client.query(
        `insert into "${schema}".identity_audit_log (event, occurred_at) values ('setup', now())`,
      );
      const rows = await client.query(`select count(*)::int as total from "${schema}".identity_audit_log`);
      expect((rows.rows[0] as { total: number }).total).toBeGreaterThan(0);

      // No grant, so the failure is the privilege check, not the trigger.
      const update = await failureCode(
        client.query(`update "${schema}".identity_audit_log set event = 'logout'`),
      );
      const removal = await failureCode(
        client.query(`delete from "${schema}".identity_audit_log`),
      );
      return [update, removal];
    });

    expect(code).toEqual(['42501', '42501']);
  });

  it('keeps the role and its grants after a second run over existing data (idempotent)', async () => {
    await db().query(`insert into "${db().schema}".business (name) values ('Bodega La Esquina')`);

    const first = await db().provisionApplicationRole();
    const second = await db().provisionApplicationRole();

    // The role already exists from `migrate()`: both runs take the update path,
    // and a volume that already holds data ends up with the same grants as a new
    // one.
    expect(first.created).toBe(false);
    expect(second.created).toBe(false);
    expect(second.grants).toEqual(first.grants);
    // Nothing is lost by reconciling the role over existing data.
    const still = await db().query<{ total: number }>(
      `select count(*)::int as total from "${db().schema}".business`,
    );
    expect(still.rows[0]?.total).toBe(1);
    expect(second.grants.map((grant) => grant.table).sort()).toEqual(
      Object.keys(EXPECTED_PRIVILEGES).sort(),
    );
  });

  it('serves the API with that role: a request that reads the schema answers 200', async () => {
    app = await bootTestApp(testConfig({ databaseUrl: db().databaseUrl, logLevel: 'error' }));

    const response = await getJson(`${app.baseUrl}${IDENTITY_PATHS.setupStatus}`);

    // The first-run status reads `business` inside a transaction with the limited
    // role: if a grant were missing this would answer 500 (permission denied).
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ setupRequired: true });
  });
});
