/**
 * Test harness for `scripts/backup/**` (S44-S50).
 *
 * The scripts ship inside the `postgres:18-alpine` image, so the tests run them
 * in that same image, mounted read-only from the repository, and against a
 * **disposable** PostgreSQL container this file creates and removes. Nothing
 * here touches a stack of the machine: the container has its own name
 * (`mipyme-p1-t19-pg`, or `<T19_NAME_PREFIX>-pg`), its own anonymous tmpfs data
 * directory, the port the task reserves for tests (55433, or `T19_DB_PORT`) and
 * a backup folder made with `mktemp -d` outside the repository. `stopPostgres`
 * removes the container and its anonymous volumes with
 * `docker rm -f -v <exact name>`.
 *
 * The scripts read `PG*` from the environment, never from a command line, so the
 * password reaches a container through an `--env-file` written with mode 0600 in
 * the same temporary folder; it never appears in a process list of this machine.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const IMAGE = 'postgres:18-alpine';
/**
 * Container names and the published port can be moved with `T19_NAME_PREFIX`
 * and `T19_DB_PORT`, because two suites of this folder can run at the same time
 * (two writers work on `scripts/backup/**` in parallel) and would otherwise
 * remove each other's PostgreSQL. The defaults are the names and the port the
 * task reserves.
 */
const NAME_PREFIX = process.env['T19_NAME_PREFIX'] ?? 'mipyme-p1-t19';
export const PG_NAME = `${NAME_PREFIX}-pg`;
export const LOOP_NAME = `${NAME_PREFIX}-loop`;
export const LOCK_NAME = `${NAME_PREFIX}-lock`;
/** One-shot containers of the fault-injection tests (a full disk, a killed check). */
export const DISK_NAME = `${NAME_PREFIX}-disk`;
export const PARTIAL_NAME = `${NAME_PREFIX}-partial`;
export const VERIFY_NAME = `${NAME_PREFIX}-verify`;
export const DB_PORT = Number(process.env['T19_DB_PORT'] ?? 55433);
export const DB_USER = 'mipyme';
export const DB_NAME = 'mipyme';
export const DB_PASSWORD = 't19-probe-secret';

// `T19_SCRIPTS_DIR` points the same tests at a copy of the scripts (a mutation
// check while developing); it is never set by the tests themselves.
const SCRIPTS_DIR =
  process.env['T19_SCRIPTS_DIR'] ??
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'apps/api/drizzle');

/** Runs `docker` with a bounded wall clock. Never throws on a non-zero exit. */
export function docker(args, { input, timeout = 180_000, env } = {}) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    input,
    timeout,
    maxBuffer: 8 * 1024 * 1024,
    env: env === undefined ? process.env : { ...process.env, ...env },
  });
  if (result.error !== undefined) {
    throw new Error(`docker ${args.join(' ')} failed to run: ${result.error.message}`);
  }
  return result;
}

function dockerOrThrow(args, options) {
  const result = docker(args, options);
  if (result.status !== 0) {
    throw new Error(`docker ${args.join(' ')} exited ${result.status}:\n${result.stderr}`);
  }
  return result;
}

export function removeContainer(name) {
  docker(['rm', '-f', '-v', name]);
}

/** A scratch folder outside the repository; callers remove it in teardown. */
export function makeScratch() {
  const root = mkdtempSync(path.join(tmpdir(), 'mipyme-t19-'));
  const backups = path.join(root, 'backups');
  const status = path.join(root, 'status');
  mkdirSync(backups, { mode: 0o700 });
  mkdirSync(status, { mode: 0o700 });
  return { root, backups, status };
}

export function removeScratch(scratch) {
  if (scratch !== undefined) {
    rmSync(scratch.root, { recursive: true, force: true });
  }
}

/** SQL through `psql` inside the disposable container, over the unix socket. */
export function sql(statement, { database = DB_NAME } = {}) {
  return dockerOrThrow([
    'exec',
    PG_NAME,
    'psql',
    '-X',
    '-q',
    '-v',
    'ON_ERROR_STOP=1',
    '-A',
    '-t',
    '-U',
    DB_USER,
    '-d',
    database,
    '-c',
    statement,
  ]).stdout.trim();
}

export function sqlFile(source) {
  dockerOrThrow(
    [
      'exec',
      '-i',
      PG_NAME,
      'psql',
      '-X',
      '-q',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      DB_USER,
      '-d',
      DB_NAME,
    ],
    { input: source },
  );
}

/**
 * Waits for the **final** server. The image starts PostgreSQL twice on a fresh
 * data directory (a temporary server runs the init scripts and is then shut
 * down), and `pg_isready` answers for both, so one successful answer is not
 * enough: three in a row, apart in time, mean the temporary one is gone.
 */
export function waitForPostgres() {
  let consecutive = 0;
  for (let attempt = 0; attempt < 120 && consecutive < 3; attempt += 1) {
    const ready = docker([
      'exec',
      PG_NAME,
      'psql',
      '-X',
      '-q',
      '-U',
      DB_USER,
      '-d',
      DB_NAME,
      '-c',
      'select 1',
    ]);
    consecutive = ready.status === 0 ? consecutive + 1 : 0;
    if (consecutive < 3) {
      spawnSync('sleep', ['0.4']);
    }
  }
  if (consecutive < 3) {
    throw new Error('the disposable PostgreSQL did not become ready');
  }
}

/**
 * Starts the disposable server with the backup folder already mounted (the
 * pre-restore dump of S49 is written by a second container into that folder,
 * and some fixtures are taken from inside this one).
 */
export function startPostgres(backupsDir) {
  removeContainer(PG_NAME);
  dockerOrThrow([
    'run',
    '-d',
    '--name',
    PG_NAME,
    '-e',
    `POSTGRES_USER=${DB_USER}`,
    '-e',
    `POSTGRES_PASSWORD=${DB_PASSWORD}`,
    '-e',
    `POSTGRES_DB=${DB_NAME}`,
    // Nothing on the host disk: no volume to forget, and the container goes
    // away with its data.
    '--tmpfs',
    '/var/lib/postgresql',
    '-p',
    `${DB_PORT}:5432`,
    '-v',
    `${backupsDir}:/backups`,
    IMAGE,
  ]);
  waitForPostgres();
}

export function stopPostgres() {
  removeContainer(PG_NAME);
}

/**
 * Applies the real migration SQL of `apps/api/drizzle` (so the tests dump and
 * restore the tables that ship) and seeds one business, two users, the main
 * branch and three audit rows.
 *
 * The drizzle journal table is created here because the JS migrator is what
 * creates it in a real install; the scripts only count it.
 */
export function migrationFiles() {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort();
}

/**
 * Applies the real migration SQL of `apps/api/drizzle` (so the tests dump and
 * restore the tables that ship). `upTo` stops after a version prefix, which is
 * the old schema of an old backup; `after` starts past one, which is what the
 * next `up` runs over restored data (S49, S50 c).
 */
export function applyMigrations({ upTo, after } = {}) {
  for (const file of migrationFiles()) {
    const version = file.slice(0, 4);
    if (upTo !== undefined && version > upTo) {
      break;
    }
    if (after !== undefined && version <= after) {
      continue;
    }
    sqlFile(readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
  }
}

/**
 * Creates the drizzle journal table the JS migrator creates in a real install
 * and seeds one business, two users, the main branch and three audit rows.
 * `migrations` is how many journal rows the applied schema has; `withBranch`
 * is false for the schema that predates the branch table.
 */
export function seed({
  migrations = migrationFiles().length,
  withBranch = true,
  businessName = 'Negocio de prueba',
} = {}) {
  sql(`
    CREATE SCHEMA drizzle;
    CREATE TABLE drizzle.__drizzle_migrations (
      id serial PRIMARY KEY,
      hash text NOT NULL,
      created_at bigint NOT NULL
    );
    INSERT INTO drizzle.__drizzle_migrations (hash, created_at)
      SELECT md5(g::text), 1767225600000 + g * 1000 FROM generate_series(1, ${migrations}) AS g;
    INSERT INTO business (name) VALUES ('${businessName}');
    INSERT INTO identity_user (business_id, full_name, username, password_hash, role)
      SELECT id, 'Ana Pérez', 'ana', '$argon2id$probe', 'owner' FROM business;
    INSERT INTO identity_user (business_id, full_name, username, password_hash, role)
      SELECT id, 'Beto Ruiz', 'beto', '$argon2id$probe', 'cashier' FROM business;
    INSERT INTO identity_session (business_id, user_id, token_hash)
      SELECT b.id, u.id, 'probe-session-hash' FROM business b, identity_user u WHERE u.username = 'ana';
    ${
      withBranch
        ? `INSERT INTO branch (business_id, name, is_main)
      SELECT id, 'Principal', true FROM business;`
        : ''
    }
    INSERT INTO identity_audit_log (business_id, event, username, address, occurred_at)
      SELECT id, 'setup', 'ana', '192.168.1.10', now() FROM business;
    INSERT INTO identity_audit_log (business_id, event, username, address, occurred_at)
      SELECT id, 'login_succeeded', 'ana', '192.168.1.10', now() FROM business;
    INSERT INTO identity_audit_log (business_id, event, username, address, occurred_at)
      SELECT id, 'login_failed', 'beto', '192.168.1.11', now() FROM business;
  `);
}

/** The schema of a backup taken before migration 0005 (no `branch` table). */
export function seedLegacy(options = {}) {
  seed({ migrations: 5, withBranch: false, businessName: 'Negocio antiguo', ...options });
}

export function migrateAndSeed() {
  applyMigrations();
  seed();
}

function envFile(root, variables) {
  const file = path.join(root, `env-${Math.random().toString(36).slice(2)}.env`);
  const body = Object.entries(variables)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  writeFileSync(file, `${body}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return file;
}

/**
 * Runs one shipped script in a fresh `postgres:18-alpine` container that shares
 * the disposable server's network namespace, with the backup folder and the
 * status folder mounted where Compose mounts them.
 */
export function runScript(
  script,
  { root, backups, status, args = [], variables = {}, backupsReadOnly = false, timeout = 240_000 },
) {
  const environment = envFile(root, {
    PGHOST: '127.0.0.1',
    PGPORT: '5432',
    PGDATABASE: DB_NAME,
    PGUSER: DB_USER,
    PGPASSWORD: DB_PASSWORD,
    BACKUP_DIR: '/backups',
    BACKUP_STATUS_PATH: '/backup-status/status.json',
    BACKUP_LOCK_FILE: '/backups/.mipyme-backup.lock',
    ...variables,
  });
  return docker(
    [
      'run',
      '--rm',
      '--env-file',
      environment,
      '--network',
      `container:${PG_NAME}`,
      '-v',
      `${SCRIPTS_DIR}:/opt/mipyme-backup:ro`,
      '-v',
      `${backups}:/backups${backupsReadOnly ? ':ro' : ''}`,
      '-v',
      `${status}:/backup-status`,
      '--entrypoint',
      '/bin/sh',
      IMAGE,
      `/opt/mipyme-backup/${script}`,
      ...args,
    ],
    { timeout },
  );
}

/** Starts the loop or a lock holder detached, so it can be observed and stopped. */
export function startContainer(
  name,
  script,
  {
    root,
    backups,
    status,
    variables = {},
    command,
    backupsTmpfs,
    backupsReadOnly = false,
    extraVolumes = [],
  },
) {
  const environment = envFile(root, {
    PGHOST: '127.0.0.1',
    PGPORT: '5432',
    PGDATABASE: DB_NAME,
    PGUSER: DB_USER,
    PGPASSWORD: DB_PASSWORD,
    BACKUP_DIR: '/backups',
    BACKUP_STATUS_PATH: '/backup-status/status.json',
    BACKUP_LOCK_FILE: '/backups/.mipyme-backup.lock',
    ...variables,
  });
  removeContainer(name);
  // `backupsTmpfs` replaces the bind mount of the folder with a tmpfs of that
  // many bytes inside the container: the fault-injection tests need a folder
  // that fills exactly, and the files inside it never touch the host disk.
  const mounts =
    backupsTmpfs === undefined
      ? ['-v', `${backups}:/backups${backupsReadOnly ? ':ro' : ''}`]
      : ['--tmpfs', `/backups:size=${backupsTmpfs}`];
  for (const volume of extraVolumes) {
    mounts.push('-v', volume);
  }
  dockerOrThrow([
    'run',
    '-d',
    '--name',
    name,
    '--env-file',
    environment,
    '--network',
    `container:${PG_NAME}`,
    '-v',
    `${SCRIPTS_DIR}:/opt/mipyme-backup:ro`,
    ...mounts,
    '-v',
    `${status}:/backup-status`,
    '--entrypoint',
    '/bin/sh',
    IMAGE,
    ...(command === undefined ? [`/opt/mipyme-backup/${script}`] : ['-c', command]),
  ]);
}

/** Waits for a detached container to exit; stdout is its exit code. */
export function waitForContainer(name, { timeout = 240_000 } = {}) {
  return docker(['wait', name], { timeout });
}

/**
 * Runs a shell command in a fresh container with the shipped scripts mounted
 * read-only: the shared helpers of `lib.sh` are exercised as they ship, without
 * a database or a backup folder.
 */
export function runShell(command, { timeout = 120_000 } = {}) {
  return docker(
    [
      'run',
      '--rm',
      '--entrypoint',
      '/bin/sh',
      '-v',
      `${SCRIPTS_DIR}:/opt/mipyme-backup:ro`,
      IMAGE,
      '-c',
      command,
    ],
    { timeout },
  );
}

/** Runs a shell command with `directory` mounted as `/backups`. */
export function runInBackupVolume(directory, command, { readOnly = false } = {}) {
  return docker([
    'run',
    '--rm',
    '--entrypoint',
    '/bin/sh',
    '-v',
    `${directory}:/backups${readOnly ? ':ro' : ''}`,
    IMAGE,
    '-c',
    command,
  ]);
}

/** The folder the tests mount as `/opt/mipyme-backup` (the shipped scripts). */
export function scriptsDir() {
  return SCRIPTS_DIR;
}

/** Runs a command inside the disposable server container (which mounts /backups). */
export function containerExec(args, { allowFailure = false, input } = {}) {
  const result = docker(['exec', PG_NAME, ...args], { input });
  if (!allowFailure && result.status !== 0) {
    throw new Error(
      `docker exec ${PG_NAME} ${args.join(' ')} exited ${result.status}:\n${result.stderr}`,
    );
  }
  return result;
}

/**
 * Files in the backup folder are root-owned mode 0600 on purpose (S44), so the
 * host user cannot read them: the assertions inspect them from a container, as
 * the restore service does.
 */
export function backupFileMode(name) {
  return containerExec(['stat', '-c', '%a', `/backups/${name}`]).stdout.trim();
}

export function backupFileSha256(name) {
  return containerExec(['sha256sum', `/backups/${name}`]).stdout.split(/\s+/u)[0];
}

export function backupFileIsListable(name) {
  return (
    containerExec(['pg_restore', '--list', `/backups/${name}`], { allowFailure: true }).status === 0
  );
}

/** Rows of one table, as SQL `COPY`/`INSERT` statements of the dump. */
export function backupTableData(name, table) {
  return containerExec([
    'pg_restore',
    '--data-only',
    '--table',
    table,
    '--file',
    '-',
    `/backups/${name}`,
  ]).stdout;
}

/** Copies a dump and writes the matching `.sha256`, as retention fixtures. */
export function copyBackup(source, target) {
  containerExec([
    'sh',
    '-c',
    `set -eu; cd /backups; cp '${source}' '${target}'; chmod 0600 '${target}'; sha256sum '${target}' > '${target}.sha256'; chmod 0600 '${target}.sha256'`,
  ]);
}

export function removeBackupFiles(names) {
  containerExec(['sh', '-c', `cd /backups; rm -f ${names.map((name) => `'${name}'`).join(' ')}`]);
}

export function writeFileInBackupDir(name, contents) {
  containerExec(['sh', '-c', `umask 077; cat > '/backups/${name}'`], { input: contents });
}

export function logs(name) {
  const result = docker(['logs', name]);
  return `${result.stdout}${result.stderr}`;
}

export function isRunning(name) {
  const result = docker(['inspect', '-f', '{{.State.Running}}', name]);
  return result.status === 0 && result.stdout.trim() === 'true';
}

export function sleep(milliseconds) {
  spawnSync('sleep', [String(milliseconds / 1000)]);
}

/** Names of the files in the backup folder, as the host sees them. */
export function listBackups(directory) {
  return readdirSync(directory).sort();
}

export function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function readText(file) {
  return readFileSync(file, 'utf8');
}
