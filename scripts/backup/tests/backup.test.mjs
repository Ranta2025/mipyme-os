/**
 * S44-S48 against a disposable `postgres:18-alpine` (created and removed by
 * `helpers.mjs`): the dump name, the checksum, mode 0600, the atomic rename, the
 * status file, the interval and the catch-up, the single-flight lock, retention,
 * the tested restore that deletes a bad backup, and the promise that the
 * password never reaches an output, a status file or a command line.
 *
 * Time and memory are bounded: every `docker` call has a wall clock and the
 * containers are tiny. A failing run removes its container and scratch folder in
 * the `after` hook.
 */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, it } from 'node:test';

import * as h from './helpers.mjs';

const scratch = h.makeScratch();
const statusFile = join(scratch.status, 'status.json');
const DUMP_NAME = /^mipyme-\d{8}T\d{6}Z\.dump$/u;

function attempt(variables = {}, extra = {}) {
  return h.runScript('attempt.sh', {
    root: scratch.root,
    backups: scratch.backups,
    status: scratch.status,
    variables,
    ...extra,
  });
}

function status() {
  return h.readJson(statusFile);
}

function validDumps() {
  return h.listBackups(scratch.backups).filter((name) => DUMP_NAME.test(name));
}

function stopLoop() {
  h.removeContainer(h.LOOP_NAME);
  h.removeContainer(h.LOCK_NAME);
}

before(() => {
  h.startPostgres(scratch.backups);
  h.migrateAndSeed();
});

after(() => {
  stopLoop();
  h.stopPostgres();
  h.removeScratch(scratch);
});

it('stores a named, checksummed, owner-only dump and records the success (S44)', () => {
  const result = attempt();

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /backup written: mipyme-\d{8}T\d{6}Z\.dump/u);

  const dumps = validDumps();
  assert.equal(dumps.length, 1);
  const dump = dumps[0];
  // Final name only, no `.part` left behind: the rename happens after the
  // checksum and `pg_restore --list` succeeded.
  assert.deepEqual(h.listBackups(scratch.backups), [dump, `${dump}.sha256`]);
  assert.equal(h.backupFileMode(dump), '600');
  assert.equal(h.backupFileMode(`${dump}.sha256`), '600');
  const sha256 = h.backupFileSha256(dump);
  assert.match(sha256, /^[0-9a-f]{64}$/u);
  const checksumLine = h.containerExec(['cat', `/backups/${dump}.sha256`]).stdout.trim();
  assert.deepEqual(checksumLine.split(/\s+/u), [sha256, dump]);
  assert.ok(h.backupFileIsListable(dump), 'pg_restore --list must accept the dump');

  const written = status();
  assert.equal(written.lastAttempt.result, 'ok');
  assert.equal(written.failureCode, null);
  assert.equal(written.lastSuccess.fileName, dump);
  assert.equal(written.lastSuccess.sha256, sha256);
  assert.equal(
    written.lastSuccess.sizeBytes,
    Number(h.containerExec(['stat', '-c', '%s', `/backups/${dump}`]).stdout.trim()),
  );
});

it('writes exactly the five published fields of status.json (S48)', () => {
  const written = status();

  assert.deepEqual(Object.keys(written).sort(), [
    'failureCode',
    'intervalHours',
    'lastAttempt',
    'lastSuccess',
    'schemaVersion',
  ]);
  assert.equal(written.schemaVersion, 1);
  assert.equal(written.intervalHours, 24);
  assert.deepEqual(Object.keys(written.lastAttempt).sort(), ['at', 'result']);
  assert.match(written.lastAttempt.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u);
  assert.deepEqual(Object.keys(written.lastSuccess).sort(), [
    'at',
    'fileName',
    'rowCounts',
    'sha256',
    'sizeBytes',
  ]);
  // Information only (S47): rows per application table, as the restored copy
  // counted them. The drizzle journal is not an application table.
  assert.deepEqual(written.lastSuccess.rowCounts, {
    branch: 1,
    business: 1,
    identity_audit_log: 3,
    identity_session: 1,
    identity_user: 2,
  });
  // The reader on the API side runs as an unprivileged user.
  assert.equal(h.readText(statusFile).includes('password'), false);
  assert.equal(h.readText(statusFile).includes('/backups'), false);
});

it('records a failure and keeps the last success (S48)', () => {
  const before = status();
  const result = attempt({ PGPORT: '1' });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /backup attempt failed: database_unreachable/u);
  const written = status();
  assert.equal(written.lastAttempt.result, 'failed');
  assert.equal(written.failureCode, 'database_unreachable');
  // A failed attempt never loses the newest valid backup (S48).
  assert.deepEqual(written.lastSuccess, before.lastSuccess);
  assert.equal(validDumps().length, 1);
});

it('reports a first failure with no success at all, and a file the API can read', () => {
  const freshStatus = join(scratch.root, 'status-first');
  mkdirSync(freshStatus, { recursive: true });

  const result = h.runScript('attempt.sh', {
    root: scratch.root,
    backups: scratch.backups,
    status: freshStatus,
    variables: { PGPORT: '1' },
  });

  assert.notEqual(result.status, 0);
  const written = h.readJson(join(freshStatus, 'status.json'));
  assert.equal(written.lastSuccess, null);
  assert.equal(written.failureCode, 'database_unreachable');
  assert.equal(written.lastAttempt.result, 'failed');
  // No temporary status file survives the atomic rename.
  assert.deepEqual(h.listBackups(freshStatus), ['status.json']);
});

it('records a refused backup folder as dir_not_writable instead of crashing (S48)', () => {
  const result = attempt({}, { backupsReadOnly: true });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /backup attempt failed: dir_not_writable/u);
  assert.equal(status().failureCode, 'dir_not_writable');
});

it('applies retention after a valid backup and never touches foreign files (S46)', () => {
  const [current] = validDumps();
  assert.ok(current, 'the previous test must have left one valid backup');
  h.sleep(1100);

  for (const stamp of [
    '20200101T000000Z',
    '20200102T000000Z',
    '20200103T000000Z',
    '20200104T000000Z',
  ]) {
    h.copyBackup(current, `mipyme-${stamp}.dump`);
  }
  h.writeFileInBackupDir('notas.txt', 'no es un respaldo');
  h.copyBackup(current, 'pre-restore-20200105T000000Z.dump');

  const result = attempt({ BACKUP_KEEP: '2' });

  assert.equal(result.status, 0, result.stderr);
  const kept = validDumps();
  assert.equal(kept.length, 2);
  // The newest valid backups survive: the one just written and the newest of the
  // old copies. Nothing is deleted before a new valid backup exists.
  assert.deepEqual(kept.sort(), [current, status().lastSuccess.fileName].sort());
  const listing = h.listBackups(scratch.backups);
  assert.ok(listing.includes('notas.txt'));
  assert.ok(listing.includes('pre-restore-20200105T000000Z.dump'));
  assert.ok(listing.includes('pre-restore-20200105T000000Z.dump.sha256'));
  assert.equal(listing.filter((name) => name === `${current}.sha256`).length, 1);
});

it('deletes a backup that fails the tested restore and keeps the last success (S47)', () => {
  const before = status();
  const dumpsBefore = validDumps();
  h.sleep(1100);

  // A restore into a cluster of its own really fails here: the table carries a
  // row-level policy for a role that exists in the live cluster only, and roles
  // travel with the cluster, not with the dump. That is exactly the kind of
  // backup that must never be kept.
  h.sql(`
    CREATE ROLE restore_probe_role NOLOGIN;
    CREATE TABLE policy_probe (id integer PRIMARY KEY, secret text);
    INSERT INTO policy_probe VALUES (1, 'x');
    CREATE POLICY policy_probe_policy ON policy_probe TO restore_probe_role USING (true);
    ALTER TABLE policy_probe ENABLE ROW LEVEL SECURITY;
  `);

  try {
    const result = attempt();

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /does not restore into an empty cluster/u);
    assert.match(result.stderr, /backup attempt failed: verify_failed/u);

    const written = status();
    assert.equal(written.failureCode, 'verify_failed');
    assert.deepEqual(written.lastSuccess, before.lastSuccess);
    // The rejected dump is gone and nothing partial stays in the folder.
    assert.deepEqual(validDumps(), dumpsBefore);
    assert.equal(h.listBackups(scratch.backups).filter((name) => name.endsWith('.part')).length, 0);
  } finally {
    h.sql('DROP TABLE policy_probe; DROP ROLE restore_probe_role;');
  }
});

it('runs the first check at start, and only backs up again when the newest backup is old (S45)', () => {
  const newest = validDumps().sort().pop();
  assert.ok(newest);
  // Only an old backup is left: the machine was off at the usual hour, so the
  // first check has to catch up; the checks after it must not back up again.
  h.copyBackup(newest, 'mipyme-20200101T000000Z.dump');
  for (const name of validDumps()) {
    if (name !== 'mipyme-20200101T000000Z.dump') {
      h.removeBackupFiles([name, `${name}.sha256`]);
    }
  }

  h.startContainer(h.LOOP_NAME, 'backup-loop.sh', {
    root: scratch.root,
    backups: scratch.backups,
    status: scratch.status,
    variables: { BACKUP_CHECK_SECONDS: '1', BACKUP_INTERVAL_HOURS: '24', BACKUP_KEEP: '14' },
  });

  h.sleep(6000);
  const caughtUp = validDumps().filter((name) => name !== 'mipyme-20200101T000000Z.dump');
  assert.equal(caughtUp.length, 1, h.logs(h.LOOP_NAME));
  assert.equal(status().lastSuccess.fileName, caughtUp[0]);
  const log = h.logs(h.LOOP_NAME);
  assert.equal(log.match(/backup written:/gu)?.length, 1);
  // The checks that follow find the new backup fresh and do nothing.
  assert.match(log, /a recent valid backup exists/u);
  assert.equal(h.isRunning(h.LOOP_NAME), true);
  stopLoop();
});

it('does not start a second backup while one is running, and retries after it (S45)', () => {
  for (const name of validDumps()) {
    h.removeBackupFiles([name, `${name}.sha256`]);
  }

  h.startContainer(h.LOCK_NAME, null, {
    root: scratch.root,
    backups: scratch.backups,
    status: scratch.status,
    command: 'exec 9>>/backups/.mipyme-backup.lock; flock 9; sleep 30',
  });
  h.startContainer(h.LOOP_NAME, 'backup-loop.sh', {
    root: scratch.root,
    backups: scratch.backups,
    status: scratch.status,
    variables: { BACKUP_CHECK_SECONDS: '1', BACKUP_INTERVAL_HOURS: '24' },
  });

  h.sleep(3000);
  assert.deepEqual(validDumps(), []);
  assert.match(h.logs(h.LOOP_NAME), /another backup attempt is running/u);

  h.removeContainer(h.LOCK_NAME);
  h.sleep(6000);
  assert.equal(validDumps().length, 1, h.logs(h.LOOP_NAME));
  assert.equal(h.isRunning(h.LOOP_NAME), true);
  stopLoop();
});

it('never writes the database password to an output, the status file or a command line (S44)', () => {
  h.sleep(1100);
  const result = attempt();

  assert.equal(result.status, 0, result.stderr);
  const outputs = `${result.stdout}${result.stderr}`;
  assert.equal(outputs.includes(h.DB_PASSWORD), false);
  assert.equal(h.readText(statusFile).includes(h.DB_PASSWORD), false);

  // The scripts take the password from `PGPASSWORD` (or a pgpass file) only:
  // no invocation passes `--password`/`-W` to a client.
  const sources = ['lib.sh', 'attempt.sh', 'backup-loop.sh', 'tested-restore.sh', 'restore.sh'].map(
    (script) => [script, h.readText(join(h.scriptsDir(), script))],
  );
  assert.match(
    sources.map(([, source]) => source).join('\n'),
    /pg_dump|pg_restore|psql/u,
    'the scripts do use the PostgreSQL clients',
  );
  for (const [script, source] of sources) {
    assert.equal(
      /(--password|psql\s+-W|pg_dump\s+-W|pg_restore\s+-W)/u.test(source),
      false,
      script,
    );
    assert.equal(/PGPASSWORD=('|")?[^'"\s]/u.test(source), false, script);
  }
});

it('keeps running when PostgreSQL is unreachable, and records it without losing the last backup (S45)', () => {
  const newest = validDumps().sort().pop();
  assert.ok(newest);
  h.copyBackup(newest, 'mipyme-20200101T000000Z.dump');
  for (const name of validDumps()) {
    if (name !== 'mipyme-20200101T000000Z.dump') {
      h.removeBackupFiles([name, `${name}.sha256`]);
    }
  }

  h.startContainer(h.LOOP_NAME, 'backup-loop.sh', {
    root: scratch.root,
    backups: scratch.backups,
    status: scratch.status,
    // Nothing listens on that port: the database is down for this loop.
    variables: { PGPORT: '1', BACKUP_CHECK_SECONDS: '1', BACKUP_INTERVAL_HOURS: '24' },
  });

  h.sleep(6000);

  assert.equal(h.isRunning(h.LOOP_NAME), true, 'a stopped database must not crash the loop');
  const written = status();
  assert.equal(written.failureCode, 'database_unreachable');
  assert.equal(written.lastAttempt.result, 'failed');
  assert.ok(validDumps().includes('mipyme-20200101T000000Z.dump'));
  const log = h.logs(h.LOOP_NAME);
  assert.match(log, /backup attempt failed/u);
  assert.equal(
    log.match(/backup attempt failed/gu)?.length >= 2,
    true,
    'the loop retries after a failure',
  );
  stopLoop();
});
