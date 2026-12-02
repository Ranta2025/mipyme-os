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
  assert.ok(
    written.failureCode === 'disk_full' || written.failureCode === 'dump_failed',
    String(written.failureCode),
  );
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
