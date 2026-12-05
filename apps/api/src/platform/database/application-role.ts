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
 *   `APPLICATION_ROLE_PRIVILEGES`. It owns nothing, cannot create objects —
 *   temporary tables and functions included — cannot leave a large object
 *   behind, and reaches only the application database (S24).
 *
 * The last point is per database, not per role: `CONNECT`, `TEMPORARY` and the
 * `lo_*` grants live in each database, so closing the doors of the application
 * database left the same credentials able to connect to `postgres` or
 * `template1` and create an object there. The reconcile therefore closes
 * `CONNECT` on every other database of the cluster and checks the result. That
 * assumes a PostgreSQL cluster dedicated to this application (decision 0008).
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
 * `pg_catalog` functions that create a **persistent** large object (S24).
 *
 * They are the second door to "the role creates no objects", and the one a
 * `REVOKE … ON SCHEMA` cannot close: no `CREATE` is needed anywhere, because
 * `PUBLIC` may execute these functions by default and a large object is stored in
 * `pg_largeobject`, not in the schema. `select lo_create(0)` answered with a fresh
 * object id for the application role before this list existed. PostgreSQL 17 stopped
 * granting `PUBLIC` execute on `lo_import`, so those two entries are a no-op on a new
 * cluster; they stay because an older cluster, a restored default or a hand-made
 * grant must end up in the same state as a fresh install.
 *
 * Written as full signatures because `REVOKE` needs them, and kept here (a value of
 * this module) instead of inside a statement, so a reviewer sees the whole surface
 * in one place. `lo_put` and `lo_open` are not here: they write an object that must
 * already exist and be granted to the role.
 */
export const LARGE_OBJECT_CREATION_FUNCTIONS = [
  'pg_catalog.lo_creat(integer)',
  'pg_catalog.lo_create(oid)',
  'pg_catalog.lo_from_bytea(oid, bytea)',
  'pg_catalog.lo_import(text)',
  'pg_catalog.lo_import(text, oid)',
] as const;

/**
 * What the application does with each table of the schema.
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
 * - `branch`: listed, looked up, created and updated (name, address, phone,
 *   active flag). `SELECT ... FOR UPDATE` needs `UPDATE` as well, and that is the
 *   lock an edit and a deactivation take (S37). Branches are never deleted — a
 *   deactivated branch stays in the list and can be reactivated (S35) — so there is
 *   no `DELETE` here either.
 * - the six catalog tables (S12, S13): `catalog_category`, `catalog_unit`,
 *   `catalog_unit_conversion`, `catalog_product` and `catalog_barcode` are
 *   listed, created and updated (rename, move, deactivate, reactivate, or the
 *   factor of a conversion no stock uses yet), and `SELECT ... FOR UPDATE` needs
 *   `UPDATE` as well. `catalog_audit_log` is append-only in both directions:
 *   `SELECT` and `INSERT`, the same pair as the identity trail. A product, a
 *   category, a unit and a barcode are deactivated, never deleted.
 * - the two tables of block C2 (S30, S32, S34): `catalog_variant` is created,
 *   listed, edited and deactivated/reactivated, so `SELECT`, `INSERT` and
 *   `UPDATE` like the rest of the catalog; a variant is never deleted. The
 *   **one exception to “no DELETE anywhere”** is `catalog_combo_component`:
 *   S32 replaces the component list of a combo as a whole, so the unit of change
 *   is the list and the old rows have to go before the new ones arrive, in the
 *   same transaction. It carries `SELECT`, `INSERT`, `UPDATE` and `DELETE`, and
 *   no `TRUNCATE` through the generic revoke below anyway.
 *
 * - the inventory block of I1 (S17-S25): a warehouse, the settings row and a stock
 *   balance are read, created and updated (`UPDATE` is also the grant
 *   `SELECT … FOR UPDATE` needs, and the balance row **is** the lock target of every
 *   movement of S20); a document, its lines, a kardex row and an inventory audit row
 *   are append-only, so `SELECT` and `INSERT`; a layer is inserted by a receipt and
 *   updated by an exit that consumes it; the document counter is read, inserted and
 *   updated, because a posting locks it and adds one. The shared outbox is
 *   `SELECT`, `INSERT` and `UPDATE` — and that `UPDATE` is for `published_at`
 *   alone: PostgreSQL grants per table and not per column here, so the hand-written
 *   trigger of migration 0009 refuses a statement that changes the type, the
 *   payload or the instant of an event.
 *
 * No `DELETE` anywhere else: nothing the application does deletes a row.
 */
export const APPLICATION_ROLE_PRIVILEGES: ApplicationPrivilegeMap = {
  business: ['SELECT', 'INSERT'],
  branch: ['SELECT', 'INSERT', 'UPDATE'],
  identity_user: ['SELECT', 'INSERT', 'UPDATE'],
  identity_session: ['SELECT', 'INSERT', 'UPDATE'],
  identity_audit_log: ['SELECT', 'INSERT'],
  catalog_category: ['SELECT', 'INSERT', 'UPDATE'],
  catalog_unit: ['SELECT', 'INSERT', 'UPDATE'],
  catalog_unit_conversion: ['SELECT', 'INSERT', 'UPDATE'],
  catalog_product: ['SELECT', 'INSERT', 'UPDATE'],
  catalog_barcode: ['SELECT', 'INSERT', 'UPDATE'],
  catalog_variant: ['SELECT', 'INSERT', 'UPDATE'],
  /**
   * S32: the component list of a combo is replaced as a whole, so this is the one
   * table where the application deletes rows. It still cannot truncate it: the
   * map has no `TRUNCATE` and `REVOKE ALL` runs before every grant.
   */
  catalog_combo_component: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  /**
   * Block C3 (S15, S16, S35-S40): a list is created, listed, renamed, moved to
   * default and deactivated/reactivated, so `SELECT`, `INSERT` and `UPDATE` — the
   * last one is also the grant `SELECT ... FOR UPDATE` needs, and that is the lock
   * of "make default" and of the first list of a business.
   */
  catalog_price_list: ['SELECT', 'INSERT', 'UPDATE'],
  /**
   * A price is inserted and read; `UPDATE` exists for one statement only: ending
   * a price writes its `valid_to` (S37). The amount is never updated in place —
   * a new price is a new row — and nothing is ever deleted.
   */
  catalog_price: ['SELECT', 'INSERT', 'UPDATE'],
  catalog_audit_log: ['SELECT', 'INSERT'],
  /**
   * S17: warehouses are listed, created, renamed, moved to default and
   * deactivated/reactivated; `UPDATE` is also the grant of `SELECT … FOR UPDATE`,
   * which is the lock of "make default" and of the first warehouse of a business.
   */
  inventory_warehouse: ['SELECT', 'INSERT', 'UPDATE'],
  /** S23: one row per business, read and changed by the owner alone. */
  inventory_settings: ['SELECT', 'INSERT', 'UPDATE'],
  /**
   * S18, S20: the cached balance is read and written by every movement, and its row
   * is locked with `SELECT … FOR UPDATE` before it is written, so `UPDATE` as well.
   */
  inventory_stock_balance: ['SELECT', 'INSERT', 'UPDATE'],
  /** S21: a document is posted and read; it is never edited nor deleted. */
  inventory_document: ['SELECT', 'INSERT'],
  inventory_document_line: ['SELECT', 'INSERT'],
  /**
   * S19: a receipt inserts a layer, an exit writes its `quantity_remaining` back
   * under the balance lock, so `UPDATE` is needed and nothing is ever deleted.
   */
  inventory_layer: ['SELECT', 'INSERT', 'UPDATE'],
  /** S18: the kardex is append-only in both directions, like the audit trails. */
  inventory_kardex: ['SELECT', 'INSERT'],
  /** S22: the inventory trail is append-only in both directions. */
  inventory_audit_log: ['SELECT', 'INSERT'],
  /** S21: the posting locks its `(business, type)` row, adds one and writes it back. */
  inventory_document_counter: ['SELECT', 'INSERT', 'UPDATE'],
  /**
   * S22: the shared outbox. `UPDATE` exists for `published_at` alone: a dispatcher
   * marks an event as published. The trigger of migration 0009 refuses every other
   * column, so the table-level grant cannot rewrite an event.
   */
  outbox_event: ['SELECT', 'INSERT', 'UPDATE'],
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
  values: readonly string[] = [],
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

/**
 * Takes away every way the role could create an object (S24).
 *
 * `TEMPORARY` is granted to `PUBLIC` on every database by default, so revoking it
 * **from the role** leaves it in force: the grant that matters belongs to `PUBLIC`.
 * The same holds for the large-object creators of `pg_catalog`, which `PUBLIC` may
 * execute; `lo_create(0)` leaves a persistent object for a role that cannot
 * `CREATE` anything. Both are therefore revoked from `PUBLIC` and from the role,
 * and then **checked per role**: a privilege that survives — a grant through a role
 * membership, a superuser role, a future default — makes this throw instead of
 * reporting a deployment that is not limited at all.
 *
 * This is also where the migrate role shows what it needs: revoking `pg_catalog`
 * functions requires their owner or a superuser, so a role that is only the
 * database owner gets `42501` here. The migration then fails with a non-zero exit
 * and the API never starts (`service_completed_successfully`), which is the point:
 * half of this role is worse than none of it.
 */
async function revokeObjectCreation(
  client: pg.Client,
  role: string,
  database: string,
): Promise<void> {
  try {
    await execute(client, 'REVOKE TEMPORARY ON DATABASE %I FROM %I', [database, role]);
    await execute(client, 'REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', [database]);
    for (const signature of LARGE_OBJECT_CREATION_FUNCTIONS) {
      await execute(client, `REVOKE ALL PRIVILEGES ON FUNCTION ${signature} FROM %I`, [role]);
      await execute(client, `REVOKE ALL PRIVILEGES ON FUNCTION ${signature} FROM PUBLIC`);
    }
  } catch (error) {
    throw new Error(
      `No se pudieron quitar los privilegios de creación de objetos del rol ${role}: el ` +
        'usuario de migrate tiene que ser superusuario (o dueño de las funciones de ' +
        'pg_catalog y de la base de datos). Con un rol que solo es dueño de la base, ' +
        'PostgreSQL rechaza el REVOKE sobre lo_* y el despliegue quedaría sin límite.',
      { cause: error },
    );
  }

  const held = await client.query<{ privilege: string }>(
    `select held.privilege
       from (
         select 'TEMPORARY en la base de datos ' || quote_ident(current_database()) as privilege
          where has_database_privilege($1::text, current_database(), 'TEMPORARY')
         union all
         select 'EXECUTE en la función ' || signature as privilege
           from unnest($2::text[]) as signature
          where has_function_privilege($1::text, signature, 'EXECUTE')
       ) as held`,
    [role, [...LARGE_OBJECT_CREATION_FUNCTIONS]],
  );
  if (held.rowCount !== 0) {
    const still = held.rows.map((row) => row.privilege).join('; ');
    throw new Error(
      `El rol ${role} todavía puede crear objetos (${still}). No se informa un despliegue ` +
        'correcto con el privilegio concedido: quita esa concesión (por ejemplo, la ' +
        'pertenencia a otro rol que la tenga) y vuelve a correr migrate.',
    );
  }
}

/**
 * Leaves the role able to connect to the application database and to no other (S24).
 *
 * A login role may connect wherever `PUBLIC` or an explicit `GRANT` allows it, and
 * PostgreSQL grants `CONNECT` to `PUBLIC` on every database by default. Revoking
 * the privileges of the **application database** therefore limited the role to
 * that database only: with the same credentials it could still open `postgres` or
 * `template1` and create a temporary table, a temporary function or a large
 * object, because `TEMPORARY` and the `lo_*` execute grants are per database too.
 * A large object is stored in the database that created it, so it also survives
 * where nothing of this application looks.
 *
 * The role needs no other database, so every database that accepts connections
 * except the application one loses `CONNECT`, from the role and from `PUBLIC`, on
 * every run. Afterwards the result is checked per role with
 * `has_database_privilege`: a `CONNECT` that survives — a role membership, a
 * hand-made grant — makes this throw instead of reporting a deployment that is
 * not limited.
 *
 * `PUBLIC` losing `CONNECT` on the other databases affects other roles of the
 * cluster as well, which is why this assumes a cluster dedicated to this
 * application (decision 0008). The database name is never spliced: it goes
 * through `format(%I)`, so a name with a quote or a space cannot end the statement.
 */
async function revokeOtherDatabaseConnections(
  client: pg.Client,
  role: string,
  database: string,
): Promise<void> {
  try {
    const elsewhere = await client.query<{ datname: string }>(
      `select datname from pg_database where datallowconn and datname <> $1 order by datname`,
      [database],
    );
    for (const { datname } of elsewhere.rows) {
      await execute(client, 'REVOKE CONNECT ON DATABASE %I FROM %I', [datname, role]);
      await execute(client, 'REVOKE CONNECT ON DATABASE %I FROM PUBLIC', [datname]);
    }
  } catch (error) {
    throw new Error(
      `No se pudieron cerrar las conexiones del rol ${role} a las demás bases de datos del ` +
        'clúster: el usuario de migrate tiene que ser superusuario (o dueño de cada base). Con ' +
        'un rol que solo es dueño de la base de la aplicación, PostgreSQL rechaza este REVOKE y ' +
        'el rol seguiría creando objetos temporales y grandes objetos fuera de ella.',
      { cause: error },
    );
  }

  const reachable = await client.query<{ datname: string }>(
    `select datname
       from pg_database
      where datallowconn
        and has_database_privilege($1::text, datname::text, 'CONNECT')
      order by datname`,
    [role],
  );
  const names = reachable.rows.map((row) => row.datname);
  const others = names.filter((name) => name !== database);
  if (others.length > 0) {
    throw new Error(
      `El rol ${role} todavía puede conectarse a otras bases del clúster (${others.join(', ')}). ` +
        'No se informa un despliegue correcto: quita esa concesión (por ejemplo, la pertenencia ' +
        'a otro rol que la tenga) y vuelve a correr migrate.',
    );
  }
  if (!names.includes(database)) {
    throw new Error(
      `El rol ${role} no puede conectarse a la base de la aplicación (${database}), así que la ` +
        'API no podría arrancar: revisa la concesión de CONNECT de esa base.',
    );
  }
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
 * Creates or updates the application role and applies its grants, and leaves it
 * able to connect to the application database and to no other.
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

    // The database: connect, and nothing else.
    await execute(client, 'REVOKE ALL PRIVILEGES ON DATABASE %I FROM %I', [database, role]);
    await execute(client, 'GRANT CONNECT ON DATABASE %I TO %I', [database, role]);

    // `CONNECT` is granted per database, so the application database alone does not
    // limit where these credentials work (S24): every other database of the
    // cluster loses it, and the result is checked before reporting success.
    await revokeOtherDatabaseConnections(client, role, database);
    await revokeObjectCreation(client, role, database);

    const grants: ApplicationRoleGrant[] = [];
    for (const table of await tablesIn(client, schema)) {
      // Revoke first: a grant left over from an earlier map, or one a person made
      // by hand, disappears here, so the final state is exactly the map.
      await execute(client, 'REVOKE ALL PRIVILEGES ON TABLE %I.%I FROM %I', [schema, table, role]);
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
