import pg from 'pg';
import { assertSqlIdentifier } from './sql-identifier';

/**
 * The login role the API connects with (S24).
 *
 * Until this module existed, the API connected with `POSTGRES_USER`: a superuser
 * and the owner of every table. That role can drop the audit trail, disable the
 * append-only triggers, create objects and read everything, so a SQL injection or
 * a compromised process had the whole database. The deployment therefore keeps
 * two roles:
 *
 * - the **owner** (`POSTGRES_USER`) owns the schema and runs the migrations;
 * - the **application role** (created here) only logs in and uses the tables the
 *   application needs, with the privileges listed in
 *   `APPLICATION_ROLE_PRIVILEGES`.
 *
 * The migrate step runs this on every deployment, so it is idempotent by
 * construction: the role is created when missing, its password and its role
 * attributes are reset every time, and every grant is revoked and re-applied, so
 * an existing volume with data ends up in exactly the same state as a fresh one.
 * Re-applying is also what keeps the grants complete after a later migration adds
 * a table: the table appears in the schema and gets the privileges
 * `APPLICATION_ROLE_PRIVILEGES` declares for it. A static test refuses a
 * migration that creates a table nobody classified, so the map cannot drift.
 *
 * Everything runs with `format(%I)`/`format(%L)`, so every name and the password
 * are quoted by the server itself: no value is ever spliced into a statement, and
 * the password never reaches a log line (this module logs nothing at all).
 */

/** Privileges the application may hold on one table. */
export type ApplicationTablePrivilege = 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';

/** Table name to the privileges the application uses on it. */
export type ApplicationPrivilegeMap = Readonly<
  Record<string, readonly ApplicationTablePrivilege[]>
>;

/** Default login role; Compose sets `DATABASE_APP_USER` to the same value. */
export const DEFAULT_APPLICATION_ROLE = 'mipyme_app';

/**
 * What the application does with each table of the identity schema.
 *
 * Written as the minimum, table by table, and proven by `application-role.int.spec.ts`:
 *
 * - `business`: created by setup, read afterwards. Never updated or deleted.
 * - `identity_user`: listed, looked up, created, and updated (name, role,
 *   active flag, password hash). `SELECT … FOR UPDATE` needs `UPDATE` as well, and
 *   that is the lock the use cases take. Users are never deleted.
 * - `identity_session`: created at sign-in, read on every request, updated
 *   (last use, revocation). Logout revokes; it never deletes.
 * - `identity_audit_log`: append-only in both directions: `INSERT` and `SELECT`.
 *   The triggers of migration 0001 also stop the application from *changing*
 *   history, and with no `UPDATE`/`DELETE` grant it could not do it even if the
 *   triggers were dropped.
 *
 * No `DELETE` anywhere: nothing the application does deletes a row.
 */
export const APPLICATION_ROLE_PRIVILEGES: ApplicationPrivilegeMap = {
  business: ['SELECT', 'INSERT'],
  identity_user: ['SELECT', 'INSERT', 'UPDATE'],
  identity_session: ['SELECT', 'INSERT', 'UPDATE'],
  identity_audit_log: ['SELECT', 'INSERT'],
};

/** A GRANT applied to one existing table of the schema. */
export interface ApplicationRoleGrant {
  readonly table: string;
  readonly privileges: readonly ApplicationTablePrivilege[];
}

export interface ApplicationRoleReport {
  readonly role: string;
  readonly schema: string;
  /** False when the role already existed: the update path, not the create one. */
  readonly created: boolean;
  /** The grants actually applied, in the schema, for the tables that exist. */
  readonly grants: readonly ApplicationRoleGrant[];
}

export interface ApplicationRoleOptions {
  /** Connection of the owner: it creates the role and grants on its tables. */
  readonly adminDatabaseUrl: string;
  /** Login role the API will use. */
  readonly role: string;
  /** Password of that role; never logged. */
  readonly password: string;
  /** Schema the application reads and writes. `public` in the deployment. */
  readonly schema?: string;
  readonly privileges?: ApplicationPrivilegeMap;
}

const DEFAULT_SCHEMA = 'public';
const APPLICATION_NAME = 'mipyme-os-migrations';
const CONNECT_TIMEOUT_MS = 10_000;

/** The role name must be an identifier: the role it names is what gets a password. */
export function assertApplicationRole(role: string): void {
  assertSqlIdentifier(role, 'El nombre del rol de la aplicación');
}

/**
 * Runs `select format(template, …values)` and returns the statement.
 *
 * The identifiers (`%I`) and the password (`%L`) are quoted by PostgreSQL, so a
 * name or a password containing a quote cannot end the statement.
 */
async function formatted(
  client: pg.Client,
  template: string,
  values: readonly string[],
): Promise<string> {
  const parameters = values.map((_, index) => `$${index + 2}::text`).join(', ');
  const result = await client.query<{ statement: string }>(
    `select format($1::text${parameters === '' ? '' : `, ${parameters}`}) as statement`,
    [template, ...values],
  );
  const statement = result.rows[0]?.statement;
  if (statement === undefined) {
    throw new Error('format() no devolvió la sentencia del rol de la aplicación.');
  }
  return statement;
}

async function execute(
  client: pg.Client,
  template: string,
  values: readonly string[] = [],
): Promise<void> {
  await client.query(await formatted(client, template, values));
}

async function roleExists(client: pg.Client, role: string): Promise<boolean> {
  const result = await client.query('select 1 from pg_roles where rolname = $1', [role]);
  return result.rowCount === 1;
}

async function currentDatabase(client: pg.Client): Promise<string> {
  const result = await client.query<{ name: string }>('select current_database() as name');
  const name = result.rows[0]?.name;
  if (name === undefined) {
    throw new Error('No se pudo leer el nombre de la base de datos actual.');
  }
  return name;
}

/** Tables of the schema, so grants only touch what exists. */
async function tablesIn(client: pg.Client, schema: string): Promise<string[]> {
  const result = await client.query<{ relname: string }>(
    `select c.relname
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1
        and c.relkind in ('r', 'p')
      order by c.relname`,
    [schema],
  );
  return result.rows.map((row) => row.relname);
}

/**
 * Creates or updates the application role and applies its grants.
 *
 * @throws Error when a name is not a safe identifier or the password is empty;
 * never with the password itself in the message.
 */
export async function applyApplicationRole(
  options: ApplicationRoleOptions,
): Promise<ApplicationRoleReport> {
  const { role, password } = options;
  const schema = options.schema ?? DEFAULT_SCHEMA;
  const privileges = options.privileges ?? APPLICATION_ROLE_PRIVILEGES;

  assertApplicationRole(role);
  assertSqlIdentifier(schema, 'El esquema de la aplicación');
  if (password.trim() === '') {
    throw new Error('La contraseña del rol de la aplicación está vacía.');
  }
  for (const [table, tablePrivileges] of Object.entries(privileges)) {
    assertSqlIdentifier(table, 'Una tabla de la aplicación');
    if (tablePrivileges.length === 0) {
      throw new Error(`La tabla ${table} no declara ningún privilegio para la aplicación.`);
    }
  }

  const client = new pg.Client({
    connectionString: options.adminDatabaseUrl,
    application_name: APPLICATION_NAME,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
  });
  await client.connect();

  try {
    const created = !(await roleExists(client, role));
    if (created) {
      await execute(client, 'CREATE ROLE %I', [role]);
    }
    // Always, not only on creation: an existing volume keeps whatever attributes
    // the old role had, and the password is what the API will now present.
    await execute(
      client,
      'ALTER ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L',
      [role, password],
    );

    const database = await currentDatabase(client);

    // The schema: reachable, and not writable. `USAGE` is what lets the
    // unqualified statements of the repositories resolve at all; no `CREATE`
    // means the application cannot add objects, so it cannot create a table, a
    // function or a trigger. The `PUBLIC` revoke is a no-op on a fresh PostgreSQL
    // 15+ cluster and closes an old volume where `PUBLIC` could still create.
    await execute(client, 'REVOKE ALL PRIVILEGES ON SCHEMA %I FROM %I', [schema, role]);
    await execute(client, 'REVOKE CREATE ON SCHEMA %I FROM PUBLIC', [schema]);
    await execute(client, 'GRANT USAGE ON SCHEMA %I TO %I', [schema, role]);

    // The database: connect, and nothing else. `REVOKE ALL` also takes TEMPORARY
    // away, which the default `PUBLIC` grant would otherwise leave open.
    await execute(client, 'REVOKE ALL PRIVILEGES ON DATABASE %I FROM %I', [database, role]);
    await execute(client, 'GRANT CONNECT ON DATABASE %I TO %I', [database, role]);

    const grants: ApplicationRoleGrant[] = [];
    for (const table of await tablesIn(client, schema)) {
      // Revoke first: a grant left over from an earlier map, or one a person made
      // by hand, disappears here, so the final state is exactly the map.
      await execute(client, 'REVOKE ALL PRIVILEGES ON TABLE %I.%I FROM %I', [
        schema,
        table,
        role,
      ]);
      const tablePrivileges = privileges[table] ?? [];
      if (tablePrivileges.length === 0) {
        // Not the application's table (the migrator's journal, a probe table in
        // the integration schema): it stays out of reach.
        continue;
      }
      await execute(client, `GRANT ${tablePrivileges.join(', ')} ON TABLE %I.%I TO %I`, [
        schema,
        table,
        role,
      ]);
      grants.push({ table, privileges: tablePrivileges });
    }

    return { role, schema, created, grants };
  } finally {
    await client.end();
  }
}
