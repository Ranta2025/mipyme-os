import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type IntegrationDatabase,
  startIntegrationDatabase,
} from '../testing/integration-database.test-support';
import { applyApplicationRole } from './application-role';
import { postgresErrorCode } from './postgres-errors';

/**
 * S24: the limited role reaches **one** database, the application one.
 *
 * `CONNECT`, `TEMPORARY` and the `lo_*` grants are per database, not per cluster.
 * Revoking them in the application database therefore left the same credentials
 * able to connect to `postgres` and `template1` and create a temporary table, a
 * temporary function or a large object there — and a large object lives in the
 * database it was created in, so it is not something the application's own
 * database can clean up. The migrate step closes `CONNECT` on every other
 * database of the cluster and checks the result with `has_database_privilege`.
 *
 * The databases below are the ones every PostgreSQL cluster has, plus one that
 * this file creates, names with the characters that need quoting and drops again:
 * `REVOKE … ON DATABASE` cannot take the name as a parameter, so the name is
 * quoted by the server (`format(%I)`) and a name that would break the statement
 * must not survive as a silently ignored failure.
 *
 * The suite needs the documented credentials, which are the superuser `initdb`
 * creates: creating a database, creating roles and taking `PUBLIC`'s `CONNECT`
 * away all need more than owning one database (see decision 0008).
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

/** `databaseUrl` pointed at `name`: same credentials, no `search_path`, no override. */
function urlOf(databaseUrl: string, name: string): URL {
  const url = new URL(databaseUrl);
  url.pathname = `/${encodeURIComponent(name)}`;
  url.search = '';
  return url;
}

/** A client of the application role against `name`. */
function applicationClient(name: string): pg.Client {
  return new pg.Client({
    connectionString: urlOf(db().databaseUrl, name).toString(),
    connectionTimeoutMillis: 5_000,
  });
}

/** SQLSTATE the application role gets when it tries to connect to `name`. */
async function connectionCode(name: string): Promise<string | undefined> {
  const client = applicationClient(name);
  try {
    await client.connect();
    return undefined;
  } catch (error) {
    return postgresErrorCode(error);
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** What the application role still manages to create in `name`; rolled back. */
async function createdIn(name: string): Promise<string[]> {
  const client = applicationClient(name);
  try {
    await client.connect();
  } catch {
    // No connection, no object: that is the expected answer for a closed database.
    return [];
  }
  const created: string[] = [];
  try {
    for (const [what, statement] of [
      ['temporary table', 'create temporary table probe_tmp (x int)'],
      ['large object', 'select lo_create(0)'],
    ] as const) {
      await client.query('begin');
      await client.query(statement).then(
        () => created.push(what),
        () => undefined,
      );
      await client.query('rollback');
    }
  } finally {
    await client.end().catch(() => undefined);
  }
  return created;
}

/** True when the application role currently holds `CONNECT` on `name` (S24). */
async function mayConnect(name: string): Promise<boolean> {
  const result = await db().query<{ allowed: boolean }>(
    `select has_database_privilege($1::text, $2::text, 'CONNECT') as allowed`,
    [db().applicationRole, name],
  );
  return result.rows[0]?.allowed === true;
}

/** Runs `template` quoted by the server, so no name in this file is spliced. */
async function runFormatted(template: string, values: readonly string[]): Promise<void> {
  const parameters = values.map((_, index) => `$${index + 2}::text`).join(', ');
  const result = await db().query<{ statement: string }>(
    `select format($1::text${parameters === '' ? '' : `, ${parameters}`}) as statement`,
    [template, ...values],
  );
  const statement = result.rows[0]?.statement;
  if (statement === undefined) {
    throw new Error('format() no devolvió la sentencia.');
  }
  await db().query(statement);
}

/** SQLSTATE of the expected failure; `undefined` means the call resolved. */
async function failureCode(call: Promise<unknown>): Promise<string | undefined> {
  try {
    await call;
    return undefined;
  } catch (error) {
    return postgresErrorCode(error);
  }
}

describe('the limited role reaches only the application database (S24)', () => {
  it('still connects to the application database, where the API works', async () => {
    const current = await db().query<{ name: string }>('select current_database() as name');
    const name = current.rows[0]?.name;
    if (name === undefined) {
      throw new Error('No se pudo leer el nombre de la base de datos actual.');
    }

    // The revocation must leave the one database the role needs: the API and the
    // Compose healthcheck keep working against it.
    expect(await mayConnect(name)).toBe(true);
    expect(await connectionCode(name)).toBeUndefined();
  });

  for (const other of ['postgres', 'template1']) {
    it(`cannot connect to ${other}, so it creates nothing there`, async () => {
      // `42501`: permission denied for database.
      expect(await connectionCode(other)).toBe('42501');
      expect(await mayConnect(other)).toBe(false);
      expect(await createdIn(other)).toEqual([]);
    });
  }

  it('leaves the owner and the healthcheck connection working', async () => {
    // The owner applies the migrations and answers `pg_isready -U <owner> -d
    // <application database>` for the Compose healthcheck: closing the other
    // databases is about the application role only, so a superuser keeps
    // connecting everywhere and the deployment keeps starting.
    for (const name of ['postgres', 'template1']) {
      const client = new pg.Client({
        connectionString: urlOf(db().ownerDatabaseUrl, name).toString(),
        connectionTimeoutMillis: 5_000,
      });
      try {
        await client.connect();
        await client.query('select 1');
      } finally {
        await client.end().catch(() => undefined);
      }
    }
  });

  it('closes a database whose name needs quoting, without splicing the name', async () => {
    const name = `It Otra "base" ${randomBytes(4).toString('hex')}`;
    await runFormatted('create database %I', [name]);
    try {
      // An open database on purpose: one that already existed with `PUBLIC` still
      // able to connect, which is what an older cluster looks like. Without the
      // grant this one would inherit `template1`'s closed ACL and pass for the
      // wrong reason.
      await runFormatted('grant connect on database %I to public', [name]);
      expect(await connectionCode(name)).toBeUndefined();

      // A name with a quote would end the statement if it were spliced; the run
      // that reports success is part of what this checks.
      const report = await db().provisionApplicationRole();
      expect(report.role).toBe(db().applicationRole);

      expect(await connectionCode(name)).toBe('42501');
      expect(await mayConnect(name)).toBe(false);
      expect(await createdIn(name)).toEqual([]);

      // The migrate service repeats the revocation on every `up`, so a second run
      // over the already closed database has to succeed as well.
      await expect(db().provisionApplicationRole()).resolves.toMatchObject({
        role: db().applicationRole,
      });
    } finally {
      await runFormatted('drop database %I', [name]);
    }
  });

  it('fails instead of reporting success while CONNECT survives on another database', async () => {
    // Reached through a role of its own, so neither `REVOKE … FROM <role>` nor the
    // `PUBLIC` one removes it: the reconcile has to notice and fail, because
    // reporting success would leave the door open on a deployment nobody checks.
    const group = `it_connect_${randomBytes(4).toString('hex')}`;
    await runFormatted('create role %I', [group]);
    try {
      await runFormatted('grant connect on database %I to %I', ['postgres', group]);
      await runFormatted('grant %I to %I', [group, db().applicationRole]);

      await expect(db().provisionApplicationRole()).rejects.toThrow(
        /todavía puede conectarse a otras bases del clúster/u,
      );
    } finally {
      await runFormatted('revoke %I from %I', [group, db().applicationRole]);
      await runFormatted('revoke all privileges on database %I from %I', ['postgres', group]);
      await runFormatted('drop role %I', [group]);
    }

    // With the leftover gone the same call succeeds, so the failure above was the
    // surviving privilege and not a reconcile that is broken.
    await expect(db().provisionApplicationRole()).resolves.toMatchObject({
      role: db().applicationRole,
    });
  });

  it('fails for a migrate user that cannot revoke on a database it does not own', async () => {
    // A migrate user that owns the database it administers and can create roles,
    // but owns neither `postgres` nor `template1`: PostgreSQL refuses every step
    // that needs more than one database (the role attributes, the `pg_catalog`
    // revoke and this cluster-wide `CONNECT` revoke). None of them is swallowed:
    // the call rejects, so `migrate` exits non-zero instead of reporting a role
    // that is limited only where it was already limited.
    const name = `it ajena ${randomBytes(4).toString('hex')}`;
    const migrateRole = `it_migrate_${randomBytes(4).toString('hex')}`;
    const applicationRole = `it_simapp_${randomBytes(4).toString('hex')}`;
    const password = randomBytes(18).toString('base64url');
    await runFormatted('create role %I login createrole password %L', [migrateRole, password]);
    await runFormatted('create database %I owner %I', [name, migrateRole]);
    try {
      const url = urlOf(db().ownerDatabaseUrl, name);
      url.username = migrateRole;
      url.password = password;

      const code = await failureCode(
        applyApplicationRole({
          adminDatabaseUrl: url.toString(),
          role: applicationRole,
          password,
          privileges: {},
        }),
      );

      // `42501`: permission denied (the first refusal PostgreSQL gives a role that
      // is not a cluster superuser).
      expect(code).toBe('42501');
    } finally {
      await runFormatted('drop database %I', [name]);
      await runFormatted('drop role if exists %I', [applicationRole]);
      await runFormatted('drop role %I', [migrateRole]);
    }
  });
});
