import { afterEach, describe, expect, it } from 'vitest';
import {
  type IntegrationDatabase,
  postgresErrorCode,
  startIntegrationDatabase,
} from '../../../platform/testing/integration-database.test-support';

/**
 * S9: the first real schema is versioned SQL applied with drizzle-kit's journal,
 * and the audit table is append-only in the database itself, so no code path can
 * rewrite history (S7).
 *
 * Every run gets its own throwaway schema; the journal table lives inside it, so
 * two runs never share migration state.
 */

let target: IntegrationDatabase | undefined;

afterEach(async () => {
  await target?.close();
  target = undefined;
});

async function migrated(): Promise<IntegrationDatabase> {
  const database = await startIntegrationDatabase();
  await database.migrate();
  return database;
}

describe('identity migrations (S9)', () => {
  it('creates the identity tables from an empty schema', async () => {
    target = await migrated();

    const tables = await target.query<{ table_name: string }>(
      `select table_name from information_schema.tables
        where table_schema = $1 order by table_name`,
      [target.schema],
    );

    // `uow_probe` belongs to the harness; the rest is what the migrations create.
    expect(tables.rows.map((row) => row.table_name)).toEqual([
      '__drizzle_migrations',
      'business',
      'identity_audit_log',
      'identity_session',
      'identity_user',
      'uow_probe',
    ]);
  });

  it('enforces one business per install with a unique constraint', async () => {
    target = await migrated();

    await target.query(`insert into business (name) values ('Bodega')`);

    let code: string | undefined;
    try {
      await target.query(`insert into business (name) values ('Otra')`);
    } catch (error) {
      code = postgresErrorCode(error) ?? (error as { code?: string }).code;
    }

    expect(code).toBe('23505');
  });

  it('enforces usernames unique ignoring case', async () => {
    target = await migrated();
    const business = await target.query<{ id: string }>(
      `insert into business (name) values ('Bodega') returning id`,
    );
    const businessId = business.rows[0]?.id;

    await target.query(
      `insert into identity_user (business_id, full_name, username, password_hash, role)
       values ($1, 'Ana', 'Ana', 'hash', 'owner')`,
      [businessId],
    );

    let code: string | undefined;
    try {
      await target.query(
        `insert into identity_user (business_id, full_name, username, password_hash, role)
         values ($1, 'Otra', 'ana', 'hash', 'cashier')`,
        [businessId],
      );
    } catch (error) {
      code = postgresErrorCode(error) ?? (error as { code?: string }).code;
    }

    expect(code).toBe('23505');
  });

  it('stores sessions by token hash and rejects a duplicate one', async () => {
    target = await migrated();
    const business = await target.query<{ id: string }>(
      `insert into business (name) values ('Bodega') returning id`,
    );
    const user = await target.query<{ id: string }>(
      `insert into identity_user (business_id, full_name, username, password_hash, role)
       values ($1, 'Ana', 'ana', 'hash', 'owner') returning id`,
      [business.rows[0]?.id],
    );
    const hash = 'a'.repeat(64);

    await target.query(
      `insert into identity_session (business_id, user_id, token_hash) values ($1, $2, $3)`,
      [business.rows[0]?.id, user.rows[0]?.id, hash],
    );

    let code: string | undefined;
    try {
      await target.query(
        `insert into identity_session (business_id, user_id, token_hash) values ($1, $2, $3)`,
        [business.rows[0]?.id, user.rows[0]?.id, hash],
      );
    } catch (error) {
      code = postgresErrorCode(error) ?? (error as { code?: string }).code;
    }

    expect(code).toBe('23505');
  });

  it('applies the journal again without repeating a migration', async () => {
    target = await migrated();

    await expect(target.migrate()).resolves.toBeUndefined();

    const journal = await target.query<{ total: number }>(
      `select count(*)::int as total from "${target.schema}".__drizzle_migrations`,
    );
    expect(journal.rows[0]?.total).toBeGreaterThan(0);
  });

  it('refuses to update or delete an audit record (S7: append-only)', async () => {
    target = await migrated();
    await target.query(
      `insert into identity_audit_log (event, username, address, occurred_at)
       values ('login_failed', 'ana', '10.0.0.5', now())`,
    );

    await expect(target.query(`update identity_audit_log set username = 'otra'`)).rejects.toThrow(
      /append-only/i,
    );
    await expect(target.query(`delete from identity_audit_log`)).rejects.toThrow(/append-only/i);

    const remaining = await target.query<{ total: number }>(
      `select count(*)::int as total from identity_audit_log`,
    );
    expect(remaining.rows[0]?.total).toBe(1);
  });
});
