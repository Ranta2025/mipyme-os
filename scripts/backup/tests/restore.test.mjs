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
  const openSleeper = () => {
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
  };

  openSleeper();
  try {
    await waitForSessions(1);
    const result = restore([mainDump, '--yes']);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Detén el panel y la API/u);
    // One session is singular in Spanish: "hay 1 sesión conectada".
    assert.match(result.stderr, /hay 1 sesión conectada a la base de datos/u);
    assert.equal(/hay 1 sesiones/u.test(result.stderr), false);
    assert.match(result.stderr, /No se restauró nada/u);
    assert.equal(businessName(), before);
    assert.deepEqual(preRestoreDumps(), []);

    // Two are plural, and the number is the one that is really there.
    openSleeper();
    await waitForSessions(2);
    const plural = restore([mainDump, '--yes']);

    assert.notEqual(plural.status, 0);
    assert.match(plural.stderr, /hay 2 sesiones conectadas a la base de datos/u);
    assert.match(plural.stderr, /No se restauró nada/u);
    assert.equal(businessName(), before);
    assert.deepEqual(preRestoreDumps(), []);
  } finally {
    // Only the sessions this test opened; they are queries inside the disposable
    // container, not processes of this machine.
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
  // A real dump that cannot be loaded: it carries a row-level policy for a role
  // that only existed in the cluster where it was taken. The policy is created
  // after the tables and their data have been loaded, so the failure really
  // happens mid-way, inside the one transaction.
  const failingDump = 'mipyme-20200102T000000Z.dump';
  h.sql(`
    CREATE ROLE restore_probe_role NOLOGIN;
    CREATE TABLE policy_probe (id integer PRIMARY KEY);
    INSERT INTO policy_probe VALUES (1);
    ALTER TABLE policy_probe ENABLE ROW LEVEL SECURITY;
    CREATE POLICY policy_probe_policy ON policy_probe TO restore_probe_role USING (true);
  `);
  h.containerExec([
    'sh',
    '-c',
    `set -eu; cd /backups; PGUSER=${h.DB_USER} pg_dump -Fc --no-owner --no-privileges -f '${failingDump}' ${h.DB_NAME}; sha256sum '${failingDump}' > '${failingDump}.sha256'; chmod 0600 '${failingDump}' '${failingDump}.sha256'`,
  ]);
  h.sql('DROP TABLE policy_probe; DROP ROLE restore_probe_role');

  const copiesBefore = preRestoreDumps().length;
  const auditBefore = auditCount();
  // Changed after the dump: a successful restore would bring the old values back.
  h.sql("update business set name = 'Cambiado después del respaldo'");
  h.sql(
    "insert into identity_user (business_id, full_name, username, password_hash, role) select id, 'Carla', 'carla', 'x', 'cashier' from business",
  );

  try {
    const result = restore([failingDump, '--yes']);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /La restauración falló/u);
    assert.match(result.stderr, /la base quedó como estaba/u);

    // The dropped schemas come back too: the drop is inside the same
    // transaction as the load, so nothing of the current database is lost.
    assert.equal(businessName(), 'Cambiado después del respaldo');
    assert.equal(userCount(), 3);
    assert.equal(auditCount(), auditBefore);
    assert.equal(h.sql("select to_regclass('public.branch') is not null"), 't');
    assert.equal(h.sql("select to_regclass('drizzle.__drizzle_migrations') is not null"), 't');
    assert.equal(Number(h.sql('select count(*) from branch where is_main')), 1);
    assert.equal(h.sql("select to_regclass('public.policy_probe') is null"), 't');

    const copies = preRestoreDumps();
    assert.equal(copies.length, copiesBefore + 1);
    const copy = copies.sort().pop();
    assert.match(h.backupTableData(copy, 'business'), /Cambiado después del respaldo/u);
  } finally {
    h.removeBackupFiles([failingDump, `${failingDump}.sha256`]);
  }
});

it('leaves no partial pre-restore copy when that copy cannot be written (S49)', () => {
  const before = businessName();
  const copiesBefore = preRestoreDumps().length;
  // The folder of the restore is the shared backup folder, so the listing after
  // the failure has to be exactly the one before it.
  const folderBefore = h.listBackups(scratch.backups);
  // `pg_dump` of the current state dies after writing part of the file, which is
  // what a full disk or a killed container does. A half-written file must not
  // stay behind: it would carry the name of a complete copy of the previous
  // state and retention never deletes `pre-restore-*` files (S46). The database
  // must stay untouched.
  //
  // The failure is injected with a `pg_dump` earlier in `PATH` instead of a full
  // disk on purpose: it is the same moment of the script (the dump of the
  // current state, after the checksum and the session check, before anything is
  // replaced) and it does not depend on the size of a temporary filesystem.
  h.startContainer(h.PARTIAL_NAME, null, {
    root: scratch.root,
    backups: scratch.backups,
    status: scratch.status,
    command: `mkdir -p /tmp/shim
cat > /tmp/shim/pg_dump <<'SHIM'
#!/bin/sh
target=''
for argument in "$@"; do
  case $argument in
    --file=*) target=$(printf '%s' "$argument" | sed 's/^--file=//') ;;
  esac
done
printf 'half a dump' > "$target"
exit 1
SHIM
chmod 0755 /tmp/shim/pg_dump
PATH=/tmp/shim:$PATH /bin/sh /opt/mipyme-backup/restore.sh "/backups/${mainDump}" --yes
restore_status=$?
printf 'LIST-START\\n'
ls -A /backups
printf 'LIST-END\\n'
printf 'EXIT=%s\\n' "$restore_status"
exit 0`,
  });

  h.waitForContainer(h.PARTIAL_NAME);
  const log = h.logs(h.PARTIAL_NAME);
  h.removeContainer(h.PARTIAL_NAME);

  assert.match(log, /No se pudo guardar una copia del estado actual/u, log);
  assert.match(log, /EXIT=1/u, log);
  // `docker logs` merges stdout and stderr, so the listing is read between two
  // markers and only the lines that are a bare file name are kept.
  const listing = log.slice(log.indexOf('LIST-START'), log.indexOf('LIST-END'));
  const files = listing
    .split('\n')
    .slice(1)
    .map((line) => line.trim())
    .filter((line) => /^[\w.-]+$/u.test(line))
    .sort();
  assert.deepEqual(files, folderBefore, `a failed pre-restore dump leaves no file behind: ${log}`);
  assert.equal(preRestoreDumps().length, copiesBefore);
  assert.equal(businessName(), before);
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

it('writes the checksum of the pre-restore copy, so the safety copy restores (S49)', () => {
  // The state before the restore, told apart by its name and by one extra user
  // (a name of its own: the tests of this file share one database).
  h.sql("update business set name = 'Estado anterior a la restauración'");
  h.sql(
    "insert into identity_user (business_id, full_name, username, password_hash, role) select id, 'Dora', 'dora', 'x', 'cashier' from business",
  );
  const usersBefore = userCount();
  const copiesBefore = preRestoreDumps().length;

  const restored = restore([mainDump, '--yes']);
  assert.equal(restored.status, 0, restored.stderr);
  assert.equal(businessName(), 'Negocio de prueba');
  assert.equal(userCount(), 2);

  const copies = preRestoreDumps();
  assert.equal(copies.length, copiesBefore + 1);
  const copy = copies.sort().pop();
  // The copy is a backup like any other for the restore service: file, mode and
  // a checksum in the same `<hash>  <name>` format, so the service accepts its
  // own safety copy without the owner writing anything by hand (S49).
  assert.ok(h.listBackups(scratch.backups).includes(`${copy}.sha256`), copy);
  assert.equal(h.backupFileMode(copy), '600');
  assert.equal(h.backupFileMode(`${copy}.sha256`), '600');
  const checksumFields = h
    .containerExec(['cat', `/backups/${copy}.sha256`])
    .stdout.trim()
    .split(/\s+/u);
  assert.deepEqual(checksumFields, [h.backupFileSha256(copy), copy]);
  const verified = h.containerExec(['sh', '-c', `cd /backups; sha256sum -c '${copy}.sha256'`]);
  assert.match(verified.stdout, new RegExp(`${copy}: OK`, 'u'));

  // Going back: the safety copy holds the earlier state and the service restores
  // it like any other backup.
  h.sleep(1100);
  const rollback = restore([copy, '--yes']);

  assert.equal(rollback.status, 0, rollback.stderr);
  assert.match(rollback.stdout, /Restauración terminada/u);
  assert.equal(businessName(), 'Estado anterior a la restauración');
  assert.equal(userCount(), usersBefore);
  assert.equal(Number(h.sql("select count(*) from identity_user where username = 'dora'")), 1);
});
