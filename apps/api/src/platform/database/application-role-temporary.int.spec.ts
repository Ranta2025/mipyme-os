import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type IntegrationDatabase,
  startIntegrationDatabase,
} from '../testing/integration-database.test-support';
import { postgresErrorCode } from './postgres-errors';

/**
 * S24: the role the API connects with cannot create objects, temporary ones
 * included, and cannot leave anything persistent behind either.
 *
 * Two doors are open to a role that owns no table and has no `CREATE` on the
 * schema, and neither is closed by a `REVOKE … ON SCHEMA`:
 *
 * - `TEMPORARY`. PostgreSQL grants it to `PUBLIC` on every database, so a
 *   `REVOKE ALL PRIVILEGES ON DATABASE … FROM <role>` does **not** touch it: the
 *   role still creates temporary tables, temporary functions and temporary
 *   schemas. That is the mistake this file exists to catch.
 * - large objects. `lo_create(0)` (and `lo_creat`, `lo_from_bytea`, `lo_import`)
 *   create a **persistent** large object for a role that cannot `CREATE`
 *   anything else, because `PUBLIC` may execute those `pg_catalog` functions by
 *   default.
 *
 * The revoke must also hold on a volume that already has data, so a second
 * reconciliation is checked here, and a grant that survives the revoke must make
 * the migration fail instead of reporting success.
 *
 * `startIntegrationDatabase` provisions the role for every run and `migrate()`
 * reconciles it after the migrations, exactly like the Compose `migrate` service.
 */

let database: IntegrationDatabase | undefined;

beforeEach(async () => {
  database = await startIntegrationDatabase();
  await database.migrate();
});

afterEach(async () => {
  await database?.close();
  database = undefined;
});

function db(): IntegrationDatabase {
  if (database === undefined) {
    throw new Error('la base de integración no está levantada');
  }
  return database;
}

/** Runs `work` on one client of the application role; the role answers for itself. */
async function withApplicationClient<T>(work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({
    connectionString: db().databaseUrl,
    connectionTimeoutMillis: 5_000,
  });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end().catch(() => undefined);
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

/** Name of the database the run connects to, for the database-level grants. */
async function currentDatabase(): Promise<string> {
  const result = await db().query<{ name: string }>('select current_database() as name');
  const name = result.rows[0]?.name;
  if (name === undefined) {
    throw new Error('No se pudo leer el nombre de la base de datos actual.');
  }
  return name;
}

/** True when the application role may create temporary objects (S24). */
async function holdsTemporary(): Promise<boolean> {
  const result = await db().query<{ temp: boolean }>(
    `select has_database_privilege($1::text, current_database(), 'TEMPORARY') as temp`,
    [db().applicationRole],
  );
  return result.rows[0]?.temp === true;
}

describe('the limited role cannot create objects (S24)', () => {
  it('is refused temporary tables and functions', async () => {
    // `TEMPORARY` reaches the role through `PUBLIC`: revoking it from the role
    // alone leaves it in force, which is what the assertions below notice.
    expect(await holdsTemporary()).toBe(false);

    const codes = await withApplicationClient(async (client) => [
      await failureCode(client.query('create temporary table probe_tmp (x int)')),
      await failureCode(
        client.query("create function pg_temp.probe_fn() returns int language sql as 'select 1'"),
      ),
      // The temporary schema itself: `pg_temp` is where a temporary function or
      // table lives, and creating in it needs the same privilege.
      await failureCode(client.query('create table pg_temp.probe_tmp2 (x int)')),
    ]);

    // `42501`: permission denied to create temporary objects in this database.
    expect(codes).toEqual(['42501', '42501', '42501']);
  });

  it('cannot create a persistent large object either', async () => {
    const before = await db().query<{ total: number }>(
      'select count(*)::int as total from pg_largeobject_metadata',
    );

    const codes = await withApplicationClient(async (client) => [
      // `lo_create(0)`: the call that silently created a real large object while
      // the role "could not create objects".
      await failureCode(client.query('select lo_create(0)')),
      await failureCode(client.query("select lo_from_bytea(0, 'prueba'::bytea)")),
      await failureCode(client.query('select lo_creat(-1)')),
      await failureCode(client.query("select lo_import('/etc/hostname')")),
    ]);

    expect(codes).toEqual(['42501', '42501', '42501', '42501']);
    // Nothing was left behind: the rejected calls stored no large object.
    const after = await db().query<{ total: number }>(
      'select count(*)::int as total from pg_largeobject_metadata',
    );
    expect(after.rows[0]?.total).toBe(before.rows[0]?.total);
  });

  it('leaves no large-object creator executable by the role', async () => {
    // Read from the server instead of a copy of the list in the module: a
    // signature that stops existing does not hide a creator that still works.
    const creators = await db().query<{ signature: string }>(
      `select p.oid::regprocedure::text as signature
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'pg_catalog'
          and p.proname in ('lo_creat', 'lo_create', 'lo_from_bytea', 'lo_import')
          and has_function_privilege($1::text, p.oid, 'EXECUTE')
        order by 1`,
      [db().applicationRole],
    );

    expect(creators.rows.map((row) => row.signature)).toEqual([]);
  });

  it('keeps every creation door closed when it reconciles again over existing data', async () => {
    await db().query(`insert into "${db().schema}".business (name) values ('Bodega La Esquina')`);

    // A second run over a volume that already holds data: the same two steps the
    // Compose `migrate` service repeats on every `up`.
    await db().provisionApplicationRole();
    await db().provisionApplicationRole();

    expect(await holdsTemporary()).toBe(false);

    const codes = await withApplicationClient(async (client) => [
      await failureCode(client.query('create temporary table probe_tmp (x int)')),
      await failureCode(client.query('select lo_create(0)')),
    ]);
    expect(codes).toEqual(['42501', '42501']);

    const rows = await db().query<{ total: number }>(
      `select count(*)::int as total from "${db().schema}".business`,
    );
    expect(rows.rows[0]?.total).toBe(1);
  });

  it('fails instead of reporting success while a creation privilege survives the revoke', async () => {
    // A privilege that reaches the role through a role of its own is removed by
    // neither `REVOKE … FROM <role>` nor the `PUBLIC` one: the reconcile must
    // notice it and fail, because reporting success would leave the hole open on
    // a deployment nobody looks at again.
    const databaseName = await currentDatabase();
    const group = `it_lo_${randomBytes(4).toString('hex')}`;
    await db().query(`create role "${group}"`);
    try {
      await db().query(`grant temporary on database "${databaseName}" to "${group}"`);
      await db().query(`grant execute on function pg_catalog.lo_create(oid) to "${group}"`);
      await db().query(`grant "${group}" to "${db().applicationRole}"`);

      await expect(db().provisionApplicationRole()).rejects.toThrow(/crear objetos/u);
    } finally {
      await db().query(`revoke "${group}" from "${db().applicationRole}"`);
      await db().query(`revoke all privileges on database "${databaseName}" from "${group}"`);
      await db().query(
        `revoke all privileges on function pg_catalog.lo_create(oid) from "${group}"`,
      );
      await db().query(`drop role "${group}"`);
    }

    // With the leftover gone the same call succeeds, so the failure above was
    // about the surviving privilege and not about the reconcile being broken.
    await expect(db().provisionApplicationRole()).resolves.toMatchObject({
      role: db().applicationRole,
    });
  });
});
