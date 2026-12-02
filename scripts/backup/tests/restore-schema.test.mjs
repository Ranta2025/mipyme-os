/**
 * S49, S50 (b) and (c) against a disposable `postgres:18-alpine`: a restore
 * succeeds whatever schema the database has now, because it replaces the
 * application schemas inside the same transaction instead of asking
 * `pg_restore --clean` to drop objects a newer migration made dependent.
 *
 * The old schema is the real one of migrations 0000-0004 (no `branch` table);
 * the newer one is the tree of this repository (0005 adds the branch table and
 * its foreign key). The cases are the four the owner can really meet: an older
 * backup over the newer schema (upgrade, something broke, restore the backup
 * taken before the upgrade), a newer backup over an older schema, the same
 * schema in place, and an empty database (a new machine).
 */
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';

import * as h from './helpers.mjs';

const scratch = h.makeScratch();
const DUMP_NAME = /^mipyme-\d{8}T\d{6}Z\.dump$/u;

let oldDump = '';
let newDump = '';

function attempt() {
  return h.runScript('attempt.sh', {
    root: scratch.root,
    backups: scratch.backups,
    status: scratch.status,
  });
}

function restore(args) {
  return h.runScript('restore.sh', {
    root: scratch.root,
    backups: scratch.backups,
    status: scratch.status,
    args,
  });
}

function validDumps() {
  return h.listBackups(scratch.backups).filter((name) => DUMP_NAME.test(name));
}

function businessName() {
  return h.sql('select name from business');
}

function userCount() {
  return Number(h.sql('select count(*) from identity_user'));
}

function count(statement) {
  return Number(h.sql(statement));
}

function dropApplicationSchemas() {
  // An empty install still has an empty `public`: the DROP leaves the database
  // as a new machine has it, with no application table at all.
  h.sql('drop schema public cascade; drop schema drizzle cascade; create schema public');
}

before(() => {
  h.startPostgres(scratch.backups);
  // The schema of the backup taken before the upgrade (S50 c).
  h.applyMigrations({ upTo: '0004' });
  h.seedLegacy();
  const created = attempt();
  assert.equal(created.status, 0, created.stderr);
  [oldDump] = validDumps();
  assert.ok(oldDump, 'the old-schema backup must exist');
  assert.equal(h.sql("select to_regclass('public.branch') is null"), 't');

  // The next `up` of an upgraded install: migration 0005 runs over the data and
  // gives the business its main branch. The name distinguishes this backup from
  // the one taken before the upgrade.
  h.applyMigrations({ after: '0004' });
  assert.equal(h.sql("select to_regclass('public.branch') is not null"), 't');
  h.sql("update business set name = 'Negocio actualizado'");
  // Backup names have one-second resolution: wait so the two dumps cannot share
  // a name and the second one cannot overwrite the first.
  h.sleep(1100);

  const upgraded = attempt();
  assert.equal(upgraded.status, 0, upgraded.stderr);
  newDump = validDumps()
    .filter((name) => name !== oldDump)
    .sort()
    .pop();
  assert.ok(newDump, 'the current-schema backup must exist');
});

after(() => {
  h.stopPostgres();
  h.removeScratch(scratch);
});

it('restores an older-schema backup over the newer schema, in place (S49, S50 c)', () => {
  // What the owner changed after the backup was taken: it must be gone.
  h.sql("update business set name = 'Cambiado después del respaldo'");
  h.sql(
    "insert into identity_user (business_id, full_name, username, password_hash, role) select id, 'Carla', 'carla', 'x', 'cashier' from business",
  );
  h.sql("insert into branch (business_id, name) select id, 'Sucursal nueva' from business");
  assert.equal(userCount(), 3);

  const result = restore([oldDump, '--yes']);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Restauración terminada/u);
  // The old backup is back, byte for byte in its data: the table the newer
  // schema added is gone and no constraint of it can block the drop.
  assert.equal(businessName(), 'Negocio antiguo');
  assert.equal(userCount(), 2);
  assert.equal(h.sql("select to_regclass('public.branch') is null"), 't');
  // What a sign-in after the restore needs (S50 a, first part of S50 c): the
  // restored owner row, with the hash the dump held.
  assert.equal(h.sql("select role from identity_user where username = 'ana'"), 'owner');
  assert.equal(
    h.sql("select password_hash from identity_user where username = 'ana'"),
    '$argon2id$probe',
  );
  assert.equal(count('select count(*) from identity_audit_log'), 3);
  // The migration journal is the one of the old dump, so the next `up` sees
  // 0005 pending and nothing before it (S49, S50 c).
  assert.equal(count('select count(*) from drizzle.__drizzle_migrations'), 5);
  // Every restored table belongs to the owner role that runs `migrate`, which
  // is what lets that step apply the grants of the application role again
  // (S24, S49).
  assert.equal(
    count(
      "select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'p') and pg_get_userbyid(c.relowner) <> current_user",
    ),
    0,
  );
  // The previous state stays recoverable.
  const copies = h
    .listBackups(scratch.backups)
    .filter((name) => /^pre-restore-\d{8}T\d{6}Z\.dump$/u.test(name));
  assert.equal(copies.length, 1);
  assert.ok(h.backupFileIsListable(copies[0]));
  assert.match(h.backupTableData(copies[0], 'branch'), /Sucursal nueva/u);

  // The next `up` applies the newer migration over the restored data, once.
  h.applyMigrations({ after: '0004' });
  assert.equal(count("select count(*) from branch where is_main and name = 'Principal'"), 1);
  assert.equal(count('select count(*) from branch'), 1);
  // The application keeps working on the restored install: a new branch fits
  // the recreated constraint and the audit trail accepts its event.
  h.sql("insert into branch (business_id, name) select id, 'Sucursal restaurada' from business");
  assert.equal(count('select count(*) from branch'), 2);
});

it('restores a newer backup over an older schema (S49)', () => {
  // A machine still on the old code, with the old tables only.
  dropApplicationSchemas();
  h.applyMigrations({ upTo: '0004' });
  h.seedLegacy();
  assert.equal(h.sql("select to_regclass('public.branch') is null"), 't');

  const result = restore([newDump, '--yes']);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(h.sql("select to_regclass('public.branch') is not null"), 't');
  assert.equal(businessName(), 'Negocio actualizado');
  assert.equal(count("select count(*) from branch where is_main and name = 'Principal'"), 1);
});

it('restores the same schema in place (S49, S50 a)', () => {
  h.sql("update business set name = 'Cambiado antes de restaurar'");

  const result = restore([newDump, '--yes']);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(businessName(), 'Negocio actualizado');
});

it('restores into an empty database, as on a new machine (S50 b)', () => {
  dropApplicationSchemas();
  assert.equal(h.sql("select to_regclass('public.business') is null"), 't');

  const result = restore([newDump, '--yes']);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Restauración terminada/u);
  assert.equal(h.sql("select to_regclass('public.business') is not null"), 't');
  assert.equal(h.sql("select to_regclass('drizzle.__drizzle_migrations') is not null"), 't');
  assert.equal(businessName(), 'Negocio actualizado');
  assert.equal(count("select count(*) from branch where is_main and name = 'Principal'"), 1);
});
