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
import { mkdirSync, rmdirSync, writeFileSync } from 'node:fs';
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

/**
 * Makes sure one valid backup exists and returns its name. The tests below share
 * a sorted folder, but each one also has to work when it runs alone (a focused
 * run with `--test-name-pattern`).
 */
function ensureBackup() {
  const existing = validDumps().sort().pop();
  if (existing !== undefined) {
    return existing;
  }
  const stored = attempt();
  assert.equal(stored.status, 0, stored.stderr);
  const newest = validDumps().sort().pop();
  assert.ok(newest, 'the attempt must leave one valid backup');
  return newest;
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
  const current = ensureBackup();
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
  ensureBackup();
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
  const newest = ensureBackup();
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
  const newest = ensureBackup();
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

// --- Correction round 1: bad values, stale partials, future names, status ---
// Every case below is one of the findings the independent verify recorded
// (W1, W2, W4, W5, W7). They exercise the shipped scripts, not a mock.

function freshDirectory(name, parent = scratch.root) {
  const directory = join(parent, name);
  mkdirSync(directory, { recursive: true });
  return directory;
}

it('falls back to the documented default for every bad numeric value, with one line (S45)', () => {
  // Each variable and each value class an owner can put in `.env` by hand: zero,
  // empty, text and a number too large for the shell to compare. `require_int`
  // answers the documented default and ONE Spanish line that still names the
  // English variable, and never ends the script (W5).
  const bad = ['0', '', 'no-es-un-numero', '99999999999999999999'];
  const bounds = [
    ['BACKUP_INTERVAL_HOURS', '8784'],
    ['BACKUP_CHECK_SECONDS', '999999999'],
    ['BACKUP_KEEP', '999999999'],
  ];

  for (const [variable, max] of bounds) {
    for (const raw of bad) {
      const result = h.runShell(
        `. /opt/mipyme-backup/lib.sh; require_int ${variable} '${raw}' 24 1 ${max}`,
      );

      assert.equal(
        result.status,
        0,
        `${variable}='${raw}' must not stop the script: ${result.stderr}`,
      );
      assert.equal(result.stdout.trim(), '24', `${variable}='${raw}'`);
      const lines = result.stderr
        .trim()
        .split('\n')
        .filter((line) => line !== '');
      assert.equal(lines.length, 1, `${variable}='${raw}': ${result.stderr}`);
      assert.match(lines[0], new RegExp(variable, 'u'));
      assert.match(lines[0], /AVISO/u);
      assert.match(lines[0], /se usa/u);
    }

    // A value inside the range is used as it is, without a line; a variable that
    // is not defined at all is the documented default and says nothing either.
    const valid = h.runShell(
      `. /opt/mipyme-backup/lib.sh; require_int ${variable} '7' 24 1 ${max}`,
    );
    assert.equal(valid.stdout.trim(), '7', variable);
    assert.equal(valid.stderr.trim(), '', variable);
    const missing = h.runShell(
      `. /opt/mipyme-backup/lib.sh; require_int ${variable} - 24 1 ${max}`,
    );
    assert.equal(missing.stdout.trim(), '24', variable);
    assert.equal(missing.stderr.trim(), '', variable);
  }

  // Past the bound the API accepts for `intervalHours` (a year of hours): the
  // writer never produces a status file the reader would refuse as invalid.
  const above = h.runShell(
    ". /opt/mipyme-backup/lib.sh; require_int BACKUP_INTERVAL_HOURS '8785' 24 1 8784",
  );
  assert.equal(above.stdout.trim(), '24');
  assert.equal(
    above.stderr
      .trim()
      .split('\n')
      .filter((line) => line !== '').length,
    1,
    above.stderr,
  );
});

it('never deletes a valid backup when BACKUP_KEEP is zero or text (S45, S46)', () => {
  // Two valid backups are enough to show that a `BACKUP_KEEP` of 0 or text does
  // not empty the folder: with the old `require_int` the attempt died before a
  // status was written, and a keep of 0 would have removed everything.
  // The two copies need names of their own, so the folder is emptied first:
  // earlier tests leave copies like `mipyme-20200101T000000Z.dump` behind.
  for (const name of validDumps()) {
    h.removeBackupFiles([name, `${name}.sha256`]);
  }
  const stored = attempt();
  assert.equal(stored.status, 0, stored.stderr);
  const source = validDumps().sort().pop();
  assert.ok(source, 'the attempt must leave the fixture backup');
  h.copyBackup(source, 'mipyme-20200101T000000Z.dump');
  h.copyBackup(source, 'mipyme-20200102T000000Z.dump');
  const before = validDumps();
  assert.equal(before.length, 3);

  for (const keep of ['0', 'no-es-un-numero']) {
    h.sleep(1100);
    const result = attempt({ BACKUP_KEEP: keep });

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /backup written:/u);
    const after = validDumps();
    assert.equal(after.length, before.length + 1, keep);
    for (const name of before) {
      assert.ok(after.includes(name), `${name} must survive BACKUP_KEEP='${keep}'`);
    }
    assert.equal(status().lastAttempt.result, 'ok');
    before.push(status().lastSuccess.fileName);
  }
});

it('keeps the loop running and records a status with bad values in every variable (S45)', () => {
  const backups = freshDirectory('w5-backups');
  const statusDir = freshDirectory('w5-status');

  h.startContainer(h.LOOP_NAME, 'backup-loop.sh', {
    root: scratch.root,
    backups,
    status: statusDir,
    variables: {
      BACKUP_INTERVAL_HOURS: 'abc',
      BACKUP_CHECK_SECONDS: '0',
      BACKUP_KEEP: '',
    },
  });

  h.sleep(6000);
  assert.equal(h.isRunning(h.LOOP_NAME), true, 'bad values must never end the loop');
  const log = h.logs(h.LOOP_NAME);
  for (const variable of ['BACKUP_INTERVAL_HOURS', 'BACKUP_CHECK_SECONDS', 'BACKUP_KEEP']) {
    assert.equal(
      log.match(new RegExp(`AVISO ${variable}`, 'gu'))?.length,
      1,
      `${variable} must be reported exactly once: ${log}`,
    );
  }
  const dumps = h.listBackups(backups).filter((name) => DUMP_NAME.test(name));
  assert.equal(dumps.length, 1, log);
  const written = h.readJson(join(statusDir, 'status.json'));
  assert.equal(written.lastAttempt.result, 'ok');
  assert.equal(written.intervalHours, 24, 'the default interval reaches the status file');
  assert.equal(written.lastSuccess.fileName, dumps[0]);
  stopLoop();
});

it('removes only its own stale partial files, older than an hour (S44)', () => {
  const backups = freshDirectory('w4-backups');
  const stale = '.mipyme-20200101T000000Z.dump.part';
  const staleChecksum = `${stale}.sha256`;
  const fresh = '.mipyme-20200102T000000Z.dump.part';
  const creating = h.runInBackupVolume(
    backups,
    [
      'set -eu',
      'umask 077',
      ...[stale, staleChecksum, fresh, 'notas.txt', 'old.part'].map(
        (name) => `: > /backups/${name}`,
      ),
      // 2020 is more than an hour ago whatever today is, and `touch -t` needs no
      // date arithmetic of the image.
      `touch -t 202001010000 /backups/${stale} /backups/${staleChecksum} /backups/notas.txt /backups/old.part`,
    ].join('; '),
  );
  assert.equal(creating.status, 0, creating.stderr);

  h.startContainer(h.LOOP_NAME, 'backup-loop.sh', {
    root: scratch.root,
    backups,
    status: scratch.status,
    variables: { BACKUP_CHECK_SECONDS: '1', BACKUP_INTERVAL_HOURS: '24' },
  });

  h.sleep(6000);
  const log = h.logs(h.LOOP_NAME);
  const listing = h.listBackups(backups);
  assert.equal(listing.includes(stale), false, listing.join(','));
  assert.equal(listing.includes(staleChecksum), false, listing.join(','));
  assert.match(log, /removed stale partial file: \.mipyme-20200101T000000Z\.dump\.part/u);
  // A fresh partial belongs to a running attempt and is never touched; neither
  // is a file of another pattern.
  assert.ok(listing.includes(fresh), listing.join(','));
  assert.ok(listing.includes('notas.txt'), listing.join(','));
  assert.ok(listing.includes('old.part'), listing.join(','));
  assert.equal(listing.filter((name) => DUMP_NAME.test(name)).length, 1, log);
  stopLoop();
});

it('removes the temporary folders a killed tested restore left behind, and nothing else (S47)', () => {
  const newest = ensureBackup();
  h.startContainer(h.VERIFY_NAME, null, {
    root: scratch.root,
    backups: scratch.backups,
    status: scratch.status,
    command: [
      'mkdir -p /tmp/mipyme-verify.LEFT_OVER/data /tmp/mipyme-verify.OLD/data /tmp/unrelated',
      'echo x > /tmp/mipyme-verify.LEFT_OVER/data/x',
      'echo y > /tmp/unrelated/y',
      `/bin/sh /opt/mipyme-backup/tested-restore.sh /backups/${newest} > /tmp/counts`,
      'verify_status=$?',
      'printf "EXIT=%s\\n" "$verify_status"',
      'ls -A /tmp',
      'printf "COUNT_LINES=%s\\n" "$(wc -l < /tmp/counts)"',
      'exit 0',
    ].join('; '),
  });

  h.waitForContainer(h.VERIFY_NAME);
  const log = h.logs(h.VERIFY_NAME);
  h.removeContainer(h.VERIFY_NAME);

  assert.match(log, /EXIT=0/u, log);
  const listed = log.slice(log.indexOf('EXIT=')).split('\n');
  assert.equal(
    listed.some((line) => line.startsWith('mipyme-verify.')),
    false,
    `leftovers must be gone: ${log}`,
  );
  assert.equal(listed.includes('/tmp/unrelated'), false);
  assert.ok(listed.includes('unrelated'), `an unrelated folder must survive: ${log}`);
  assert.match(log, /COUNT_LINES=[1-9]/u, 'the tested restore really counted rows');
});

it('writes a status from a recent valid backup when the status file is missing (S48)', () => {
  const stored = attempt();
  assert.equal(stored.status, 0, stored.stderr);
  const newest = validDumps().sort().pop();
  assert.ok(newest);
  const statusDir = freshDirectory('w7-status');

  h.startContainer(h.LOOP_NAME, 'backup-loop.sh', {
    root: scratch.root,
    backups: scratch.backups,
    status: statusDir,
    variables: { BACKUP_CHECK_SECONDS: '1', BACKUP_INTERVAL_HOURS: '24', BACKUP_KEEP: '14' },
  });

  h.sleep(6000);
  const written = h.readJson(join(statusDir, 'status.json'));
  const expectedAt = isoFromName(newest);
  assert.equal(written.lastAttempt.result, 'ok');
  assert.equal(written.failureCode, null);
  assert.equal(written.lastAttempt.at, expectedAt);
  assert.equal(written.lastSuccess.fileName, newest);
  assert.equal(written.lastSuccess.at, expectedAt);
  assert.deepEqual(written.lastSuccess.rowCounts, {});
  assert.equal(
    written.lastSuccess.sizeBytes,
    Number(h.containerExec(['stat', '-c', '%s', `/backups/${newest}`]).stdout.trim()),
  );
  assert.equal(
    written.lastSuccess.sha256,
    h
      .containerExec(['cat', `/backups/${newest}.sha256`])
      .stdout.trim()
      .split(/\s+/u)[0],
  );
  // The loop did not take a second backup just to fill the status file.
  assert.equal(logCounts(h.logs(h.LOOP_NAME)), 0);
  stopLoop();
});

/** `2026-12-02T15:00:00Z` of a `mipyme-20261202T150000Z.dump` name. */
function isoFromName(name) {
  const stamp = name.slice('mipyme-'.length, 'mipyme-'.length + 16);
  return `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}Z`;
}

function logCounts(log) {
  return log.match(/backup written:/gu)?.length ?? 0;
}

it('never invents a success when no valid backup exists (S48)', () => {
  const backups = freshDirectory('w7-empty');
  const statusDir = freshDirectory('w7-empty-status');

  h.startContainer(h.LOOP_NAME, 'backup-loop.sh', {
    root: scratch.root,
    backups,
    status: statusDir,
    variables: { PGPORT: '1', BACKUP_CHECK_SECONDS: '1', BACKUP_INTERVAL_HOURS: '24' },
  });

  h.sleep(6000);
  const written = h.readJson(join(statusDir, 'status.json'));
  assert.equal(written.lastAttempt.result, 'failed');
  assert.equal(written.lastSuccess, null);
  assert.equal(written.failureCode, 'database_unreachable');
  stopLoop();
});

it('reports a full folder as a failure and keeps no partial file (S44, S48)', () => {
  h.sleep(1100);
  const stored = attempt();
  assert.equal(stored.status, 0, stored.stderr);
  const newest = validDumps().sort().pop();
  assert.ok(newest);
  const previous = status();
  assert.equal(previous.lastSuccess.fileName, newest);

  // A dump of this database takes whole 4 KiB pages of a tmpfs, so a folder of
  // exactly as many pages accepts the dump and leaves no page for the
  // `.sha256`: the checksum file ends up 0 bytes and that must never be a
  // success (W2). A dump that grew instead fills the folder while it is written.
  const size = Number(h.containerExec(['stat', '-c', '%s', `/backups/${newest}`]).stdout.trim());
  const capacity = Math.ceil(size / 4096) * 4096;
  const listingFile = join(scratch.status, 'w2-listing.txt');

  h.startContainer(h.DISK_NAME, null, {
    root: scratch.root,
    backups: scratch.backups,
    status: scratch.status,
    backupsTmpfs: capacity,
    command: [
      '/bin/sh /opt/mipyme-backup/attempt.sh',
      'attempt_status=$?',
      'printf "EXIT=%s\\n" "$attempt_status"',
      'ls -A /backups > /backup-status/w2-listing.txt',
      'exit $attempt_status',
    ].join('; '),
  });
  const waited = h.waitForContainer(h.DISK_NAME);
  const log = h.logs(h.DISK_NAME);
  h.removeContainer(h.DISK_NAME);

  assert.notEqual(waited.stdout.trim(), '0', log);
  assert.equal(/backup written:/u.test(log), false, 'a full folder is never a success');
  assert.match(log, /backup attempt failed:/u);
  const after = h
    .readText(listingFile)
    .split('\n')
    .filter((line) => line !== '');
  assert.deepEqual(after, [], `nothing partial may stay in the folder: ${log}`);

  const written = status();
  assert.equal(written.lastAttempt.result, 'failed');
  // The dump itself was written completely and only its checksum did not fit:
  // that is not a write that ran out of space, so the code stays `dump_failed`
  // (R4-002 keeps this behaviour while the mid-dump case below is `disk_full`).
  assert.equal(written.failureCode, 'dump_failed', log);
  assert.deepEqual(written.lastSuccess, previous.lastSuccess, 'lastSuccess is kept');
  assert.ok(validDumps().includes(newest), 'the last good backup is untouched');
});

it('ignores a backup named in the future for due, newest and retention (S45)', () => {
  const template = ensureBackup();
  const futureName = 'mipyme-20991231T000000Z.dump';
  h.copyBackup(template, futureName);
  for (const name of validDumps()) {
    if (name !== futureName) {
      h.removeBackupFiles([name, `${name}.sha256`]);
    }
  }

  h.startContainer(h.LOOP_NAME, 'backup-loop.sh', {
    root: scratch.root,
    backups: scratch.backups,
    status: scratch.status,
    // Keep exactly one file: if the future dump counted as the newest, the
    // backup written now would be deleted and the folder would hold it alone.
    variables: { BACKUP_CHECK_SECONDS: '1', BACKUP_INTERVAL_HOURS: '24', BACKUP_KEEP: '1' },
  });

  h.sleep(6000);
  const log = h.logs(h.LOOP_NAME);
  // A future name is not "recent": the loop caught up and wrote a real backup.
  const written = status();
  assert.equal(written.lastAttempt.result, 'ok', log);
  assert.notEqual(written.lastSuccess.fileName, futureName);
  const listing = h.listBackups(scratch.backups);
  assert.ok(listing.includes(futureName), `the future dump is never deleted: ${log}`);
  assert.ok(listing.includes(`${futureName}.sha256`));
  assert.ok(
    listing.includes(written.lastSuccess.fileName),
    'the new backup is the newest, not the future one',
  );
  assert.match(log, /future/u);
  stopLoop();
});

// --- Correction round 2: decimal integers and a verified existing dump -----
// Two findings of the second verify stayed open after round 1: a leading-zero
// value (`08`, `010`) went through octal arithmetic and into `status.json`, and
// an existing dump was recorded from its `.sha256` without ever comparing it
// with the file. Both are exercised on the shipped scripts.

const NUMERIC_VARIABLES = [
  { name: 'BACKUP_INTERVAL_HOURS', fallback: '24', max: '8784' },
  { name: 'BACKUP_CHECK_SECONDS', fallback: '900', max: '999999999' },
  { name: 'BACKUP_KEEP', fallback: '14', max: '999999999' },
];

// A leading zero is presentation, not value (S45, S48): `08` is eight and `010`
// is ten, never an octal number.
const DECIMAL_WITH_ZEROS = [
  ['08', '8'],
  ['09', '9'],
  ['010', '10'],
  ['007', '7'],
];

// A plain decimal integer has digits only: a sign, a space or a decimal point is
// something else, and falls back to the documented default with one line.
const NOT_A_DECIMAL_INTEGER = [' 5', '5 ', '+5', '5.0'];

it('reads every numeric variable as a plain decimal integer, never as octal (S45, S48)', () => {
  for (const { name, fallback, max } of NUMERIC_VARIABLES) {
    for (const [raw, expected] of DECIMAL_WITH_ZEROS) {
      const result = h.runShell(
        `. /opt/mipyme-backup/lib.sh; require_int ${name} '${raw}' ${fallback} 1 ${max}`,
      );

      assert.equal(result.status, 0, `${name}='${raw}' must not stop the script: ${result.stderr}`);
      assert.equal(result.stdout.trim(), expected, `${name}='${raw}'`);
      assert.equal(result.stderr.trim(), '', `${name}='${raw}' is a valid value`);
    }

    for (const raw of NOT_A_DECIMAL_INTEGER) {
      const result = h.runShell(
        `. /opt/mipyme-backup/lib.sh; require_int ${name} '${raw}' ${fallback} 1 ${max}`,
      );

      assert.equal(result.status, 0, `${name}='${raw}' must not stop the script: ${result.stderr}`);
      assert.equal(result.stdout.trim(), fallback, `${name}='${raw}'`);
      const lines = result.stderr
        .trim()
        .split('\n')
        .filter((line) => line !== '');
      assert.equal(lines.length, 1, `${name}='${raw}': ${result.stderr}`);
      assert.match(lines[0], new RegExp(name, 'u'));
      assert.match(lines[0], /AVISO/u);
    }
  }
});

it('keeps the loop up and writes a valid JSON status with leading-zero values (S45, S48)', () => {
  const backups = freshDirectory('w5-zero-backups');
  const statusDir = freshDirectory('w5-zero-status');

  h.startContainer(h.LOOP_NAME, 'backup-loop.sh', {
    root: scratch.root,
    backups,
    status: statusDir,
    // Every variable carries a leading zero: `08` and `09` used to end the loop
    // with an arithmetic error and `010` was read as octal eight.
    variables: {
      BACKUP_INTERVAL_HOURS: '010',
      BACKUP_CHECK_SECONDS: '08',
      BACKUP_KEEP: '007',
    },
  });

  h.sleep(6000);
  assert.equal(h.isRunning(h.LOOP_NAME), true, 'a leading zero must never end the loop');
  const log = h.logs(h.LOOP_NAME);
  // The values are valid, so nothing falls back and nothing is reported.
  assert.equal(/AVISO/u.test(log), false, log);
  assert.equal(/arithmetic syntax error/u.test(log), false, log);

  // A status file with `"intervalHours":010` is not JSON at all, so the API
  // would answer `unknown`; the shipped writer must emit the decimal number.
  const raw = h.readText(join(statusDir, 'status.json'));
  assert.match(raw, /"intervalHours":10[,}]/u, raw);
  assert.equal(/"intervalHours":0[0-9]/u.test(raw), false, raw);
  const written = h.readJson(join(statusDir, 'status.json'));
  assert.equal(written.intervalHours, 10);
  assert.equal(written.lastAttempt.result, 'ok', log);
  const dumps = h.listBackups(backups).filter((name) => DUMP_NAME.test(name));
  assert.equal(dumps.length, 1, log);
  assert.equal(written.lastSuccess.fileName, dumps[0]);
  stopLoop();

  // `09` is the value that used to end the loop on its first arithmetic
  // (`$((09 * 3600))`): the loop must survive the check it makes at start.
  h.startContainer(h.LOOP_NAME, 'backup-loop.sh', {
    root: scratch.root,
    backups,
    status: statusDir,
    variables: {
      BACKUP_INTERVAL_HOURS: '09',
      BACKUP_CHECK_SECONDS: '07',
      BACKUP_KEEP: '007',
    },
  });

  h.sleep(4000);
  const secondLog = h.logs(h.LOOP_NAME);
  assert.equal(h.isRunning(h.LOOP_NAME), true, `a leading zero must never end the loop: ${secondLog}`);
  assert.equal(/arithmetic syntax error/u.test(secondLog), false, secondLog);
  // `09` is nine hours and the backup is seconds old, so the check that ran is
  // a real arithmetic decision, not a fallback to the default.
  assert.equal(h.readJson(join(statusDir, 'status.json')).intervalHours, 10, secondLog);
  stopLoop();
});

/** The `mipyme-<UTC>.dump` name `seconds` after `name`. */
function shiftedName(name, seconds) {
  const stamp = name.slice('mipyme-'.length, 'mipyme-'.length + 15);
  const iso = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}Z`;
  const shifted = new Date(Date.parse(iso) + seconds * 1000);
  const pad = (value) => String(value).padStart(2, '0');
  return `mipyme-${shifted.getUTCFullYear()}${pad(shifted.getUTCMonth() + 1)}${pad(shifted.getUTCDate())}T${pad(shifted.getUTCHours())}${pad(shifted.getUTCMinutes())}${pad(shifted.getUTCSeconds())}Z.dump`;
}

/** Every way a file can look like a backup and still not be one (S48). */
const UNTRUSTWORTHY_MODES = [
  // Corrupted after its checksum was written: `sha256sum -c` fails.
  'corrupted-after-checksum',
  // The `.sha256` next to it belongs to another file: `sha256sum -c` fails.
  'checksum-of-another-file',
  // Its checksum is right and the file is not a dump: `pg_restore --list` fails.
  'checksummed-not-a-dump',
];

function makeUntrustworthy(directory, mode, source, target) {
  const lines = ['set -eu', 'cd /backups'];
  // `source === target` corrupts the fixture dump in place, which is what a
  // machine that lost a file's tail looks like.
  const inPlace = source === target;
  if (!inPlace) {
    lines.push(`cp '${source}' '${target}'`);
  }
  if (mode === 'corrupted-after-checksum') {
    if (!inPlace) {
      lines.push(`cp '${source}.sha256' '${target}.sha256'`);
    }
    lines.push(`printf 'x' >> '${target}'`);
  } else if (mode === 'checksum-of-another-file') {
    lines.push(
      `printf 'no es este archivo' > 'notas.txt'`,
      `printf '%s  %s\\n' "$(sha256sum 'notas.txt' | awk '{ print $1 }')" '${target}' > '${target}.sha256'`,
    );
  } else {
    lines.push(
      `printf 'esto no es un respaldo de PostgreSQL\\n' > '${target}'`,
      `sha256sum '${target}' > '${target}.sha256'`,
    );
  }
  lines.push(`chmod 0600 '${target}' '${target}.sha256'`);
  const created = h.runInBackupVolume(directory, lines.join('; '));
  assert.equal(created.status, 0, created.stderr);
}

it('skips an existing dump that does not verify and records the next newest (S48)', () => {
  for (const mode of UNTRUSTWORTHY_MODES) {
    const backups = freshDirectory(`w7-skip-${mode}-backups`);
    const setupStatus = freshDirectory(`w7-skip-${mode}-setup`);
    const loopStatus = freshDirectory(`w7-skip-${mode}-status`);

    // A real, verifiable backup, taken into a folder of its own.
    const stored = h.runScript('attempt.sh', {
      root: scratch.root,
      backups,
      status: setupStatus,
    });
    assert.equal(stored.status, 0, stored.stderr);
    const good = h.listBackups(backups).filter((name) => DUMP_NAME.test(name))[0];
    assert.ok(good, `the fixture backup must exist: ${stored.stderr}`);
    const goodSha = h
      .runInBackupVolume(backups, `cat '/backups/${good}.sha256'`)
      .stdout.trim()
      .split(/\s+/u)[0];

    // A newer name that looks like a backup and is not one, so the loop has an
    // existing dump to point the status at and must refuse it.
    const untrustworthy = shiftedName(good, 1);
    makeUntrustworthy(backups, mode, good, untrustworthy);

    // No status file: this is the path that records an existing backup (W7).
    h.startContainer(h.LOOP_NAME, 'backup-loop.sh', {
      root: scratch.root,
      backups,
      status: loopStatus,
      variables: { BACKUP_CHECK_SECONDS: '1', BACKUP_INTERVAL_HOURS: '24', BACKUP_KEEP: '14' },
    });

    h.sleep(6000);
    const log = h.logs(h.LOOP_NAME);
    const written = h.readJson(join(loopStatus, 'status.json'));
    stopLoop();

    assert.equal(written.lastAttempt.result, 'ok', `${mode}: ${log}`);
    assert.equal(written.lastSuccess.fileName, good, `${mode}: the dump that verifies is used`);
    assert.equal(written.lastSuccess.sha256, goodSha, `${mode}`);
    assert.equal(written.intervalHours, 24, `${mode}`);
    assert.match(log, /existing backup does not verify/u, `${mode}: ${log}`);
    // A verified dump already exists, so no second backup is taken just to fill
    // the status file.
    assert.equal(logCounts(log), 0, `${mode}: ${log}`);
    assert.deepEqual(
      h.listBackups(backups).filter((name) => DUMP_NAME.test(name)).sort(),
      [good, untrustworthy].sort(),
      mode,
    );
  }
});

it('takes a real backup when no existing dump verifies, and invents no success (S48)', () => {
  const backups = freshDirectory('w7-none-backups');
  const setupStatus = freshDirectory('w7-none-setup');
  const loopStatus = freshDirectory('w7-none-status');

  const stored = h.runScript('attempt.sh', { root: scratch.root, backups, status: setupStatus });
  assert.equal(stored.status, 0, stored.stderr);
  const [corrupt] = h.listBackups(backups).filter((name) => DUMP_NAME.test(name));
  assert.ok(corrupt, 'the fixture backup must exist');
  // The only dump in the folder no longer matches its checksum, so there is no
  // valid backup at all.
  makeUntrustworthy(backups, 'corrupted-after-checksum', corrupt, corrupt);

  // The next attempt needs a name of its own (one-second resolution).
  h.sleep(1200);
  h.startContainer(h.LOOP_NAME, 'backup-loop.sh', {
    root: scratch.root,
    backups,
    status: loopStatus,
    variables: { BACKUP_CHECK_SECONDS: '1', BACKUP_INTERVAL_HOURS: '24', BACKUP_KEEP: '14' },
  });

  h.sleep(8000);
  const log = h.logs(h.LOOP_NAME);
  const written = h.readJson(join(loopStatus, 'status.json'));

  assert.equal(h.isRunning(h.LOOP_NAME), true);
  assert.match(log, /no existing backup verifies/u, log);
  assert.equal(written.lastAttempt.result, 'ok', log);
  assert.notEqual(written.lastSuccess.fileName, corrupt, 'the broken dump is never a success');
  const fresh = written.lastSuccess.fileName;
  assert.ok(h.listBackups(backups).includes(fresh), log);
  // The recorded success is a real backup: it verifies from the folder.
  const checked = h.runInBackupVolume(backups, `cd /backups; sha256sum -c '${fresh}.sha256'`);
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, new RegExp(`${fresh}: OK`, 'u'));
  assert.equal(
    written.lastSuccess.sha256,
    h
      .runInBackupVolume(backups, 'cat /backups/' + `${fresh}.sha256`)
      .stdout.trim()
      .split(/\s+/u)[0],
  );
  stopLoop();
});

// --- Correction round 3: an unwritable folder never ends the loop, and a -----
// --- dump that ran out of space is `disk_full`, not `dump_failed` ------------
// Two findings of the native review of the scripts slice (R4-001, R4-002). They
// exercise the shipped loop and attempt, not a mock.

it('keeps the loop alive and records dir_not_writable when the backup folder is read-only (S45, S48)', () => {
  // The status file has its own writable volume, so a folder mounted read-only
  // (an external disk remounted that way, `restart: unless-stopped` behind it)
  // must record the failure and keep the last good backup, never exit the loop:
  // a redirection error on `exec` used to end the shell and the container
  // restarted forever while the API kept reading the old `ok` (R4-001).
  const backups = freshDirectory('r4-readonly-backups');
  const statusDir = freshDirectory('r4-readonly-status');
  const stored = h.runScript('attempt.sh', { root: scratch.root, backups, status: statusDir });
  assert.equal(stored.status, 0, stored.stderr);
  const before = h.readJson(join(statusDir, 'status.json'));
  assert.equal(before.lastAttempt.result, 'ok');

  h.startContainer(h.LOOP_NAME, 'backup-loop.sh', {
    root: scratch.root,
    backups,
    status: statusDir,
    backupsReadOnly: true,
    variables: { BACKUP_CHECK_SECONDS: '1', BACKUP_INTERVAL_HOURS: '24' },
  });

  h.sleep(5000);
  const log = h.logs(h.LOOP_NAME);
  assert.equal(h.isRunning(h.LOOP_NAME), true, `a read-only folder must never end the loop: ${log}`);
  const written = h.readJson(join(statusDir, 'status.json'));
  assert.equal(written.lastAttempt.result, 'failed', log);
  assert.equal(written.failureCode, 'dir_not_writable', log);
  assert.deepEqual(written.lastSuccess, before.lastSuccess, 'the last success is kept (S48)');
  assert.match(log, /not writable/u, log);
  // One clear line per check and a new try on the next one, instead of an exit.
  assert.ok(
    (log.match(/not writable/gu)?.length ?? 0) >= 2,
    `the loop has to retry after the failure: ${log}`,
  );
  stopLoop();
});

it('keeps the loop alive and records dir_not_writable when the lock file is read-only (S45, S48)', () => {
  // The folder accepts files, but the lock file itself cannot be opened for
  // appending: the same `exec 9>>...` a read-only disk breaks (R4-001).
  const backups = freshDirectory('r4-lock-backups');
  const statusDir = freshDirectory('r4-lock-status');
  const lockFile = join(scratch.root, 'r4-lock-file');
  writeFileSync(lockFile, '', { mode: 0o600 });

  h.startContainer(h.LOOP_NAME, 'backup-loop.sh', {
    root: scratch.root,
    backups,
    status: statusDir,
    extraVolumes: [`${lockFile}:/backups/.mipyme-backup.lock:ro`],
    variables: { BACKUP_CHECK_SECONDS: '1', BACKUP_INTERVAL_HOURS: '24' },
  });

  h.sleep(5000);
  const log = h.logs(h.LOOP_NAME);
  assert.equal(
    h.isRunning(h.LOOP_NAME),
    true,
    `a read-only lock file must never end the loop: ${log}`,
  );
  const written = h.readJson(join(statusDir, 'status.json'));
  assert.equal(written.lastAttempt.result, 'failed', log);
  assert.equal(written.failureCode, 'dir_not_writable', log);
  // No backup was taken, so no success may be invented.
  assert.equal(written.lastSuccess, null, log);
  assert.match(log, /not writable/u, log);
  stopLoop();
});

it('takes the backup once the lock path accepts writes again, without a restart (S45)', () => {
  // The folder comes back (a disk plugged in again, a full folder freed): the
  // loop is still there, so the very next check takes the backup. A directory
  // where the lock file belongs refuses the append even for root, and the host
  // clears it again — the same thing the loop sees when the disk is writable.
  const backups = freshDirectory('r4-recover-backups');
  const statusDir = freshDirectory('r4-recover-status');
  const blockedLock = join(backups, '.mipyme-backup.lock');
  mkdirSync(blockedLock);

  h.startContainer(h.LOOP_NAME, 'backup-loop.sh', {
    root: scratch.root,
    backups,
    status: statusDir,
    variables: { BACKUP_CHECK_SECONDS: '1', BACKUP_INTERVAL_HOURS: '24' },
  });

  h.sleep(4000);
  const blockedLog = h.logs(h.LOOP_NAME);
  assert.equal(h.isRunning(h.LOOP_NAME), true, blockedLog);
  const failed = h.readJson(join(statusDir, 'status.json'));
  assert.equal(failed.failureCode, 'dir_not_writable', blockedLog);
  assert.equal(failed.lastSuccess, null, blockedLog);

  rmdirSync(blockedLock);
  h.sleep(14000);
  const log = h.logs(h.LOOP_NAME);
  assert.equal(h.isRunning(h.LOOP_NAME), true, `the loop survives the whole outage: ${log}`);
  const written = h.readJson(join(statusDir, 'status.json'));
  assert.equal(written.lastAttempt.result, 'ok', log);
  assert.ok(written.lastSuccess?.fileName, log);
  assert.deepEqual(
    h.listBackups(backups).filter((name) => DUMP_NAME.test(name)),
    [written.lastSuccess.fileName],
    `the backup was taken after the folder came back: ${log}`,
  );
  stopLoop();
});

it('records disk_full when the dump hits a full folder in the middle of the write (S48)', () => {
  // Free space is measured BEFORE the partial file is removed: deleting it frees
  // the folder again, so the old order recorded `dump_failed` for exactly this
  // case and sent the owner to PostgreSQL instead of to the disk (R4-002).
  const backups = freshDirectory('r4-mid-dump-backups');
  const statusDir = freshDirectory('r4-mid-dump-status');
  const stored = h.runScript('attempt.sh', { root: scratch.root, backups, status: statusDir });
  assert.equal(stored.status, 0, stored.stderr);
  const before = h.readJson(join(statusDir, 'status.json'));
  const size = Number(before.lastSuccess.sizeBytes);
  assert.ok(size > 4096, `the fixture dump has to be bigger than a page: ${size}`);

  // Half a dump: `pg_dump` itself fails with `No space left on device` while the
  // partial file still fills the folder.
  const capacity = Math.max(4096, Math.floor(size / 2 / 4096) * 4096);
  h.startContainer(h.DISK_NAME, null, {
    root: scratch.root,
    backups,
    status: statusDir,
    backupsTmpfs: capacity,
    command: [
      '/bin/sh /opt/mipyme-backup/attempt.sh',
      'attempt_status=$?',
      'printf "EXIT=%s\\n" "$attempt_status"',
      'ls -A /backups > /backup-status/r4-mid-dump-listing.txt',
      'exit $attempt_status',
    ].join('; '),
  });
  const waited = h.waitForContainer(h.DISK_NAME);
  const log = h.logs(h.DISK_NAME);
  h.removeContainer(h.DISK_NAME);

  assert.notEqual(waited.stdout.trim(), '0', log);
  assert.match(log, /No space left on device/u, log);
  const written = h.readJson(join(statusDir, 'status.json'));
  assert.equal(written.lastAttempt.result, 'failed', log);
  assert.equal(written.failureCode, 'disk_full', log);
  assert.deepEqual(written.lastSuccess, before.lastSuccess, 'lastSuccess is kept (S48)');
  // The failed attempt leaves nothing behind, so the folder goes back to what it
  // was and the owner only has to free space (S44).
  assert.deepEqual(
    h
      .readText(join(statusDir, 'r4-mid-dump-listing.txt'))
      .split('\n')
      .filter((line) => line !== ''),
    [],
    log,
  );
});

it('never reports disk_full for a failure that is not the disk (S48)', () => {
  const backups = freshDirectory('r4-pg-backups');
  const statusDir = freshDirectory('r4-pg-status');

  // The database is reachable but does not exist here, so `pg_dump` fails for its
  // own reason while the folder is empty: the owner must not be told to free
  // space (R4-002).
  const result = h.runScript('attempt.sh', {
    root: scratch.root,
    backups,
    status: statusDir,
    variables: { PGDATABASE: 'no_existe' },
  });

  assert.notEqual(result.status, 0);
  const written = h.readJson(join(statusDir, 'status.json'));
  assert.equal(written.lastAttempt.result, 'failed', result.stderr);
  assert.ok(
    written.failureCode === 'database_unreachable' || written.failureCode === 'dump_failed',
    String(written.failureCode),
  );
  assert.equal(written.lastSuccess, null);
});
