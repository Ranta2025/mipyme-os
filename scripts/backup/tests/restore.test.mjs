/**
 * S49 against a disposable `postgres:18-alpine`: the plan without `--yes`, the
 * refusal while sessions are connected, the `pre-restore-<UTC>.dump` copy, the
 * restore itself, the single-transaction guarantee when it fails in the middle,
 * the checksum gate and the Spanish messages.
 *
 * The "mid-way failure" dump is a real one: the database has a view that depends
 * on a table the dump recreates, and the view is newer than the dump, so
 * `DROP TABLE` cannot run and `--single-transaction` (which implies
 * `--exit-on-error`) has to roll everything back after the earlier tables were
 * already replaced. The assertion is that the changed data is still there.
 */
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';

import * as h from './helpers.mjs';

const scratch = h.makeScratch();
const DUMP_NAME = /^mipyme-\d{8}T\d{6}Z\.dump$/u;

let mainDump = '';

function attempt(variables = {}) {
  return h.runScript('attempt.sh', {
    root: scratch.root,
    backups: scratch.backups,
    status: scratch.status,
    variables,
  });
}

function restore(args, variables = {}) {
  return h.runScript('restore.sh', {
    root: scratch.root,
    backups: scratch.backups,
    status: scratch.status,
    args,
    variables,
  });
}

function validDumps() {
  return h.listBackups(scratch.backups).filter((name) => DUMP_NAME.test(name));
}

function preRestoreDumps() {
  return h
    .listBackups(scratch.backups)
    .filter((name) => /^pre-restore-\d{8}T\d{6}Z\.dump$/u.test(name));
}

function businessName() {
  return h.sql('select name from business');
}

function userCount() {
  return Number(h.sql('select count(*) from identity_user'));
}

function auditCount() {
  return Number(h.sql('select count(*) from identity_audit_log'));
}

function connectedSessions() {
  return Number(
    h.sql(
      "select count(*) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and backend_type = 'client backend'",
    ),
  );
}

async function waitForSessions(expected) {
  for (let attemptNumber = 0; attemptNumber < 50; attemptNumber += 1) {
    if (connectedSessions() === expected) {
      return;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
  }
  throw new Error(`the disposable database never reached ${expected} other sessions`);
}

before(() => {
  h.startPostgres(scratch.backups);
  h.migrateAndSeed();
  const created = attempt();
  assert.equal(created.status, 0, created.stderr);
  [mainDump] = validDumps();
  assert.ok(mainDump, 'the fixture backup must exist before the restore tests');
});

after(() => {
  h.stopPostgres();
  h.removeScratch(scratch);
});

it('prints the plan and changes nothing without --yes (S49)', () => {
  const before = businessName();
  const result = restore([mainDump]);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Restauración de un respaldo de MiPyME OS/u);
  assert.match(result.stdout, /Esto fue solo el plan/u);
  assert.equal(businessName(), before);
  assert.deepEqual(preRestoreDumps(), []);
});

it('refuses while other sessions are connected and says so in Spanish (S49)', async () => {
  const before = businessName();
  const sleeper = h.docker([
    'exec',
    '-d',
    h.PG_NAME,
    'psql',
    '-X',
    '-q',
    '-U',
    h.DB_USER,
    '-d',
    h.DB_NAME,
    '-c',
    'select pg_sleep(30)',
  ]);
  assert.equal(sleeper.status, 0, sleeper.stderr);

  try {
    await waitForSessions(1);
    const result = restore([mainDump, '--yes']);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Detén el panel y la API/u);
    assert.match(result.stderr, /No se restauró nada/u);
    assert.equal(businessName(), before);
    assert.deepEqual(preRestoreDumps(), []);
  } finally {
    // Only the session this test opened; it is a query inside the disposable
    // container, not a process of this machine.
    h.sql(
      "select pg_terminate_backend(pid) from pg_stat_activity where query like '%pg_sleep(30)%' and pid <> pg_backend_pid()",
    );
    await waitForSessions(0);
  }
});

it('writes a pre-restore copy, restores the backup and never prints the password (S49)', () => {
  h.sql("update business set name = 'Cambiado antes de restaurar'");
  h.sql(
    "insert into identity_user (business_id, full_name, username, password_hash, role) select id, 'Carla', 'carla', 'x', 'cashier' from business",
  );
  assert.equal(userCount(), 3);

  const result = restore([mainDump, '--yes']);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Restauración terminada/u);
  assert.match(result.stdout, /docker compose up -d/u);
  assert.equal(`${result.stdout}${result.stderr}`.includes(h.DB_PASSWORD), false);

  // The restore replaced the changed data with the backup.
  assert.equal(businessName(), 'Negocio de prueba');
  assert.equal(userCount(), 2);

  const copies = preRestoreDumps();
  assert.equal(copies.length, 1);
  const copy = copies[0];
  assert.equal(h.backupFileMode(copy), '600');
  assert.ok(h.backupFileIsListable(copy), 'the previous state must be a readable dump');
  // It was taken before the restore touched anything: it still has the changed
  // name the backup did not.
  assert.match(h.backupTableData(copy, 'business'), /Cambiado antes de restaurar/u);
});

it('leaves the data exactly as it was when the restore fails in the middle (S49)', () => {
  h.sleep(1100);
  const created = attempt();
  assert.equal(created.status, 0, created.stderr);
  const failingDump = validDumps()
    .filter((name) => name !== mainDump)
    .sort()
    .pop();
  assert.ok(failingDump);
  const copiesBefore = preRestoreDumps().length;
  const auditBefore = auditCount();

  // Changed after the dump: a successful restore would bring the old values back.
  h.sql("update business set name = 'Cambiado después del respaldo'");
  h.sql(
    "insert into identity_user (business_id, full_name, username, password_hash, role) select id, 'Carla', 'carla', 'x', 'cashier' from business",
  );
  // The view is newer than the dump and depends on a table the dump recreates,
  // so `DROP TABLE` in the --clean phase fails after earlier tables were
  // already replaced: the perfect moment to prove the rollback.
  h.sql('create view audit_probe_view as select id from identity_audit_log');

  try {
    const result = restore([failingDump, '--yes']);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /La restauración falló/u);
    assert.match(result.stderr, /la base quedó como estaba/u);

    assert.equal(businessName(), 'Cambiado después del respaldo');
    assert.equal(userCount(), 3);
    assert.equal(auditCount(), auditBefore);
    assert.equal(h.sql("select to_regclass('public.audit_probe_view') is not null"), 't');

    const copies = preRestoreDumps();
    assert.equal(copies.length, copiesBefore + 1);
    const copy = copies.sort().pop();
    assert.match(h.backupTableData(copy, 'business'), /Cambiado después del respaldo/u);
  } finally {
    h.sql('drop view audit_probe_view');
  }
});

it('refuses a dump whose checksum does not match and changes nothing (S49)', () => {
  const corrupted = 'mipyme-20200101T000000Z.dump';
  h.containerExec([
    'sh',
    '-c',
    `set -eu; cd /backups; cp '${mainDump}' '${corrupted}'; cp '${mainDump}.sha256' '${corrupted}.sha256'; printf 'x' >> '${corrupted}'; chmod 0600 '${corrupted}' '${corrupted}.sha256'`,
  ]);

  try {
    const nameBefore = businessName();
    const copiesBefore = preRestoreDumps().length;
    const result = restore([corrupted, '--yes']);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /La suma de verificación no coincide/u);
    assert.equal(businessName(), nameBefore);
    assert.equal(preRestoreDumps().length, copiesBefore);
  } finally {
    h.removeBackupFiles([corrupted, `${corrupted}.sha256`]);
  }
});

it('says in Spanish when the file is missing', () => {
  const result = restore(['no-existe.dump', '--yes']);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /No se encontró el respaldo/u);
});
