import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  APPLICATION_ROLE_PRIVILEGES,
  DEFAULT_APPLICATION_ROLE,
  assertApplicationRole,
} from './application-role';
import { defaultMigrationsFolder } from './apply-migrations';

/**
 * S24: the API connects with a login role that owns nothing and has only the
 * privileges the application uses. Which privileges a table needs is decided in
 * one place, `APPLICATION_ROLE_PRIVILEGES`; the migrate step applies it on every
 * run, so grants stay complete after later migrations that add tables.
 *
 * This file checks the classification without a database. The real grants, the
 * catalog facts (not superuser, owns no table, cannot create objects, cannot
 * disable triggers) and the audit trail's insert-and-select-only rule are
 * proven against PostgreSQL in `application-role.int.spec.ts`.
 */

/** Tables the migrations create, read from the versioned SQL that runs. */
function migratedTables(): string[] {
  const folder = defaultMigrationsFolder();
  const sql = readdirSync(folder)
    .filter((file) => file.endsWith('.sql'))
    .map((file) => readFileSync(join(folder, file), 'utf8'))
    .join('\n');
  return [...sql.matchAll(/create table "([^"]+)"/giu)].map((match) => match[1] as string);
}

describe('application role privileges (S24)', () => {
  it('reads the migrations that ship in the image', () => {
    const tables = migratedTables();

    expect(tables.length).toBeGreaterThan(0);
    expect(tables).toContain('identity_audit_log');
  });

  it('classifies every table a migration creates, so a new one cannot ship ungranted', () => {
    const unclassified = migratedTables().filter(
      (table) => APPLICATION_ROLE_PRIVILEGES[table] === undefined,
    );

    // A later migration that adds a table fails here until it says what the
    // application may do with it. The migrate step grants exactly this map.
    expect(unclassified).toEqual([]);
  });

  it('keeps the audit trail append-only for the application: insert and select only (S7, S24)', () => {
    expect([...(APPLICATION_ROLE_PRIVILEGES['identity_audit_log'] ?? [])].sort()).toEqual([
      'INSERT',
      'SELECT',
    ]);
  });

  it('gives the application DELETE only where the list itself is the unit of change (S32, S34)', () => {
    // Every catalog table refuses DELETE, because nothing is deleted; the one
    // exception is the component list of a combo, which S32 replaces as a whole:
    // the old rows go and the new ones arrive in the same transaction, and there
    // is no soft-deleted component to keep.
    const withDelete = Object.entries(APPLICATION_ROLE_PRIVILEGES)
      .filter(([, privileges]) => privileges.includes('DELETE'))
      .map(([table]) => table);

    expect(withDelete).toEqual(['catalog_combo_component']);
  });

  it('keeps the variant table append-and-update, never deleted (S30, S34)', () => {
    // A variant is created, edited, deactivated and reactivated: `UPDATE` is also
    // the grant `SELECT ... FOR UPDATE` needs, as in the rest of the catalog.
    expect([...(APPLICATION_ROLE_PRIVILEGES['catalog_variant'] ?? [])].sort()).toEqual([
      'INSERT',
      'SELECT',
      'UPDATE',
    ]);
  });

  it('lets the application replace the components of a combo as a whole (S32, S34)', () => {
    // The list is the unit of change, so the use case deletes the components of
    // the combo and inserts the new list in one transaction; it still reads and
    // updates nothing else about them (`position` is written on insert).
    expect([...(APPLICATION_ROLE_PRIVILEGES['catalog_combo_component'] ?? [])].sort()).toEqual([
      'DELETE',
      'INSERT',
      'SELECT',
      'UPDATE',
    ]);
  });

  it('gives the branch table exactly what the use cases need: select, insert and update (S35, S43)', () => {
    // Created, listed, edited, deactivated and reactivated: `UPDATE` is also the
    // grant `SELECT ... FOR UPDATE` needs, and that is the lock of an edit or a
    // deactivation (S37). Branches are never deleted, so no `DELETE`.
    expect([...(APPLICATION_ROLE_PRIVILEGES['branch'] ?? [])].sort()).toEqual([
      'INSERT',
      'SELECT',
      'UPDATE',
    ]);
  });

  it('gives the catalog tables what the use cases need, and no DELETE (S12, S13)', () => {
    // Created, listed, edited, deactivated and reactivated. `UPDATE` is also the
    // grant `SELECT … FOR UPDATE` needs, and that is the lock an edit and a
    // deactivation take, exactly like `branch` (S37).
    for (const table of [
      'catalog_category',
      'catalog_unit',
      'catalog_unit_conversion',
      'catalog_product',
      'catalog_barcode',
    ]) {
      expect([...(APPLICATION_ROLE_PRIVILEGES[table] ?? [])].sort(), table).toEqual([
        'INSERT',
        'SELECT',
        'UPDATE',
      ]);
    }
    // A conversion can only change while no stock uses it (S9); that is an
    // `UPDATE`, and the domain refuses it once inventory arrives.
  });

  it('gives the price lists of C3 select, insert and update, and still no DELETE (S16, S40)', () => {
    // S35: a list is created, renamed, moved to default, deactivated and
    // reactivated. S37: a price is inserted, read and closed by writing its
    // `valid_to`; the amount of a stored price never changes. Nothing is deleted.
    for (const table of ['catalog_price_list', 'catalog_price']) {
      expect([...(APPLICATION_ROLE_PRIVILEGES[table] ?? [])].sort(), table).toEqual([
        'INSERT',
        'SELECT',
        'UPDATE',
      ]);
    }
  });

  it('gives the inventory block the privileges of S17-S25, and no DELETE (S25)', () => {
    // A warehouse, the settings row, the balance cache, a layer and the counter are
    // read, inserted and updated; `UPDATE` is also what `SELECT … FOR UPDATE`
    // needs, and the balance row is the lock target of every movement (S20).
    for (const table of [
      'inventory_warehouse',
      'inventory_settings',
      'inventory_stock_balance',
      'inventory_layer',
      'inventory_document_counter',
    ]) {
      expect([...(APPLICATION_ROLE_PRIVILEGES[table] ?? [])].sort(), table).toEqual([
        'INSERT',
        'SELECT',
        'UPDATE',
      ]);
    }

    // A document, its lines, the kardex and the inventory trail are append-only
    // (S18, S21, S22): no `UPDATE`, so not even the owner's triggers are the only
    // guard.
    for (const table of [
      'inventory_document',
      'inventory_document_line',
      'inventory_kardex',
      'inventory_audit_log',
    ]) {
      expect([...(APPLICATION_ROLE_PRIVILEGES[table] ?? [])].sort(), table).toEqual([
        'INSERT',
        'SELECT',
      ]);
    }
  });

  it('gives the shared outbox UPDATE for published_at only, stated where it is granted (S22)', () => {
    // A dispatcher marks an event as published; the trigger of migration 0009
    // refuses a statement that changes anything else on the row.
    expect([...(APPLICATION_ROLE_PRIVILEGES['outbox_event'] ?? [])].sort()).toEqual([
      'INSERT',
      'SELECT',
      'UPDATE',
    ]);
  });

  it('keeps the catalog trail append-only for the application (S12)', () => {
    expect([...(APPLICATION_ROLE_PRIVILEGES['catalog_audit_log'] ?? [])].sort()).toEqual([
      'INSERT',
      'SELECT',
    ]);
  });

  it('grants no TRUNCATE anywhere, so the append-only guards cannot be bypassed by a grant', () => {
    for (const [table, privileges] of Object.entries(APPLICATION_ROLE_PRIVILEGES)) {
      expect(privileges, table).not.toContain('TRUNCATE');
    }
  });

  it('names a role that is an identifier, never a fragment of SQL', () => {
    expect(DEFAULT_APPLICATION_ROLE).toBe('mipyme_app');
    expect(() => assertApplicationRole('mipyme_app')).not.toThrow();
    // Anything that could end the statement, quote itself or split the name is
    // refused before it reaches a `GRANT`.
    for (const invalid of [
      '',
      ' ',
      'mipyme app',
      'mipyme-app',
      'app"; drop role mipyme; --',
      "app'",
      'a'.repeat(64),
    ]) {
      expect(() => assertApplicationRole(invalid), invalid).toThrow(/rol/i);
    }
  });
});
