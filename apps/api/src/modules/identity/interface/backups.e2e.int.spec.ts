import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BACKUP_STATUS_API_PATH,
  BACKUP_STATUS_DEFAULT_FILE_PATH,
  IDENTITY_PATHS,
  type ApiErrorEnvelope,
  type BackupStatusResponse,
  type UserResponse,
} from '@mipyme-os/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  bootTestApp,
  getJson,
  testConfig,
  type HttpResponse,
  type TestApp,
} from '../../../platform/testing/app-harness.test-support';
import {
  type IntegrationDatabase,
  startIntegrationDatabase,
} from '../../../platform/testing/integration-database.test-support';

/**
 * `GET /api/v1/backups/status` over real HTTP (S51), with the limited
 * application role (S24, S43).
 *
 * Three things are proven here and none of them is a style preference:
 *
 * - the capability is `viewBackups`: the owner and the admin read the status, the
 *   cashier and the warehouse get 403 with the common envelope, and no session
 *   gets 401 — the guard decides, before any file is opened;
 * - the five states come out of real fixture files, including the `unknown` of a
 *   missing, unreadable or invalid one, always with HTTP 200: a failed or missing
 *   backup never turns into a 500 and never takes the panel down;
 * - the answer is the contract and nothing else. It carries no file name, no
 *   path, no checksum, no credential, and nothing it returns is cached.
 */
const COOKIE_NAME = 'mipyme_session';
const OWNER = {
  businessName: 'Bodega La Esquina',
  ownerFullName: 'Ana Pérez',
  username: 'ana',
  password: 'frase segura 123',
};
const ADMIN_PASSWORD = 'clave admin 123';
const CASHIER_PASSWORD = 'clave cajera 123';
const WAREHOUSE_PASSWORD = 'clave almacen 123';
const SHA256 = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08';
const RESPONSE_KEYS = ['failureCode', 'lastAttemptAt', 'lastSuccessAt', 'sizeBytes', 'state'];

let app: TestApp | undefined;
let target: IntegrationDatabase | undefined;
let fixtureDir = '';
let statusPath = '';

beforeEach(async () => {
  target = await startIntegrationDatabase();
  await target.migrate();
  fixtureDir = await mkdtemp(join(tmpdir(), 'mipyme-backup-status-'));
  statusPath = join(fixtureDir, 'status.json');
  app = await bootTestApp(
    testConfig({ databaseUrl: target.databaseUrl, backupStatusPath: statusPath }),
  );
});

afterEach(async () => {
  await app?.close();
  await target?.close();
  await rm(fixtureDir, { recursive: true, force: true });
  app = undefined;
  target = undefined;
  fixtureDir = '';
  statusPath = '';
});

function baseUrl(): string {
  if (app === undefined) {
    throw new Error('la aplicación no está levantada');
  }
  return app.baseUrl;
}

async function request(
  method: string,
  path: string,
  options: { body?: unknown; cookie?: string } = {},
): Promise<HttpResponse> {
  return await getJson(`${baseUrl()}${path}`, {
    method,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    headers: {
      'content-type': 'application/json',
      ...(options.cookie === undefined ? {} : { cookie: options.cookie }),
    },
  });
}

function cookieOf(response: HttpResponse): string {
  const header = response.headers
    .getSetCookie()
    .find((candidate) => candidate.startsWith(`${COOKIE_NAME}=`));
  if (header === undefined) {
    throw new Error('la respuesta no trae la cookie de sesión');
  }
  return header.split(';')[0] ?? '';
}

function errorOf(response: HttpResponse): ApiErrorEnvelope['error'] {
  return (response.body as ApiErrorEnvelope).error;
}

async function setup(): Promise<string> {
  const response = await request('POST', IDENTITY_PATHS.setup, { body: OWNER });
  expect(response.status).toBe(201);
  return cookieOf(response);
}

async function loginAs(username: string, password: string): Promise<HttpResponse> {
  return await request('POST', IDENTITY_PATHS.login, { body: { username, password } });
}

async function createUser(
  owner: string,
  role: 'admin' | 'cashier' | 'warehouse',
  username: string,
  password: string,
  fullName: string,
): Promise<UserResponse> {
  const response = await request('POST', IDENTITY_PATHS.users, {
    cookie: owner,
    body: { fullName, username, role, password },
  });
  expect(response.status).toBe(201);
  return response.body as UserResponse;
}

function instantMinutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

function attempt(result: 'ok' | 'failed', minutesAgo = 30): Record<string, unknown> {
  return { at: instantMinutesAgo(minutesAgo), result };
}

function success(
  minutesAgo = 60,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    at: instantMinutesAgo(minutesAgo),
    fileName: 'mipyme-20261202T030000Z.dump',
    sizeBytes: 1_048_576,
    sha256: SHA256,
    rowCounts: { business: 1, identity_user: 4 },
    ...overrides,
  };
}

async function writeStatus(content: unknown): Promise<void> {
  await writeFile(
    statusPath,
    typeof content === 'string' ? content : JSON.stringify(content),
    'utf8',
  );
}

async function removeStatus(): Promise<void> {
  await rm(statusPath, { force: true });
}

async function backupStatus(cookie?: string): Promise<HttpResponse> {
  return await request('GET', BACKUP_STATUS_API_PATH, {
    ...(cookie === undefined ? {} : { cookie }),
  });
}

async function statusOf(cookie: string): Promise<BackupStatusResponse> {
  const response = await backupStatus(cookie);
  expect(response.status).toBe(200);
  return response.body as BackupStatusResponse;
}

async function auditCount(): Promise<number> {
  const rows = await target?.query<{ total: number }>(
    'select count(*)::int as total from identity_audit_log',
  );
  return rows?.rows[0]?.total ?? 0;
}

describe('backup status access (S12, S51)', () => {
  it('answers 401 without a session and 403 to every role but owner and admin, changing nothing', async () => {
    const owner = await setup();
    await createUser(owner, 'admin', 'bea', ADMIN_PASSWORD, 'Bea Admin');
    await createUser(owner, 'cashier', 'carla', CASHIER_PASSWORD, 'Carla Caja');
    await createUser(owner, 'warehouse', 'wally', WAREHOUSE_PASSWORD, 'Wally Almacén');
    const admin = cookieOf(await loginAs('bea', ADMIN_PASSWORD));
    const cashier = cookieOf(await loginAs('carla', CASHIER_PASSWORD));
    const warehouse = cookieOf(await loginAs('wally', WAREHOUSE_PASSWORD));

    await writeStatus({
      schemaVersion: 1,
      intervalHours: 24,
      lastAttempt: attempt('ok'),
      lastSuccess: success(),
      failureCode: null,
    });
    const before = await readFile(statusPath, 'utf8');
    const auditsBefore = await auditCount();

    const anonymous = await backupStatus();
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get('cache-control')).toBe('no-store');

    for (const cookie of [cashier, warehouse]) {
      const forbidden = await backupStatus(cookie);
      expect(forbidden.status).toBe(403);
      expect(errorOf(forbidden)).toMatchObject({
        code: 'FORBIDDEN',
        message: 'No tienes permiso para realizar esta acción.',
      });
      expect(forbidden.headers.get('cache-control')).toBe('no-store');
    }

    for (const cookie of [owner, admin]) {
      const allowed = await backupStatus(cookie);
      expect(allowed.status).toBe(200);
      expect(allowed.headers.get('cache-control')).toBe('no-store');
      expect((allowed.body as BackupStatusResponse).state).toBe('ok');
    }

    // A refused read changes nothing: not the file, not the audit trail.
    expect(await readFile(statusPath, 'utf8')).toBe(before);
    expect(await auditCount()).toBe(auditsBefore);
  });

  it('keeps the endpoint read-only: reading never adds an audit row', async () => {
    const owner = await setup();
    await writeStatus({
      schemaVersion: 1,
      intervalHours: 24,
      lastAttempt: attempt('ok'),
      lastSuccess: success(),
      failureCode: null,
    });
    const before = await auditCount();

    await statusOf(owner);
    await statusOf(owner);

    expect(await auditCount()).toBe(before);
  });
});

describe('backup status states (S51)', () => {
  it('answers unknown for a missing file, with every other field null', async () => {
    const owner = await setup();
    await removeStatus();

    const response = await backupStatus(owner);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      state: 'unknown',
      lastAttemptAt: null,
      lastSuccessAt: null,
      sizeBytes: null,
      failureCode: null,
    });
  });

  it('answers never while no successful backup exists', async () => {
    const owner = await setup();
    await writeStatus({
      schemaVersion: 1,
      intervalHours: 24,
      lastAttempt: attempt('failed'),
      lastSuccess: null,
      failureCode: 'database_unreachable',
    });

    const body = await statusOf(owner);
    expect(body).toEqual({
      state: 'never',
      lastAttemptAt: expect.any(String) as string,
      lastSuccessAt: null,
      sizeBytes: null,
      failureCode: 'database_unreachable',
    });
  });

  it('answers ok for a fresh backup', async () => {
    const owner = await setup();
    await writeStatus({
      schemaVersion: 1,
      intervalHours: 24,
      lastAttempt: attempt('ok'),
      lastSuccess: success(60),
      failureCode: null,
    });

    const body = await statusOf(owner);
    expect(body.state).toBe('ok');
    expect(body.sizeBytes).toBe(1_048_576);
    expect(body.failureCode).toBeNull();
    expect(Number.isNaN(Date.parse(body.lastSuccessAt ?? ''))).toBe(false);
  });

  it('answers failed for a failed last attempt that is not stale', async () => {
    const owner = await setup();
    await writeStatus({
      schemaVersion: 1,
      intervalHours: 24,
      lastAttempt: attempt('failed', 30),
      lastSuccess: success(60),
      failureCode: 'disk_full',
    });

    const body = await statusOf(owner);
    expect(body.state).toBe('failed');
    expect(body.failureCode).toBe('disk_full');
    // The last good backup stays reported: it is the file that really exists.
    expect(typeof body.lastSuccessAt).toBe('string');
    expect(body.sizeBytes).toBe(1_048_576);
  });

  it('answers stale past twice the interval, and stale wins over failed', async () => {
    const owner = await setup();
    // 25 hours for a daily backup: one missed run, still ok (not twice yet).
    await writeStatus({
      schemaVersion: 1,
      intervalHours: 24,
      lastAttempt: attempt('ok', 60),
      lastSuccess: success(25 * 60),
      failureCode: null,
    });
    expect((await statusOf(owner)).state).toBe('ok');

    await writeStatus({
      schemaVersion: 1,
      intervalHours: 24,
      lastAttempt: attempt('failed', 30),
      lastSuccess: success(72 * 60),
      failureCode: 'verify_failed',
    });
    const body = await statusOf(owner);
    expect(body.state).toBe('stale');
    expect(body.failureCode).toBe('verify_failed');
    expect(body.sizeBytes).toBe(1_048_576);
  });

  it('answers unknown, never a guess or a 500, for instants dated from the future', async () => {
    const owner = await setup();
    // The writer refuses a dump dated more than ten minutes ahead; the reader
    // refuses a status instant dated that far ahead too, so a clock gone wrong
    // cannot silence the next backups with a file that always looks fresh.
    await writeStatus({
      schemaVersion: 1,
      intervalHours: 24,
      lastAttempt: attempt('ok', -11),
      lastSuccess: success(-11),
      failureCode: null,
    });

    const response = await backupStatus(owner);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      state: 'unknown',
      lastAttemptAt: null,
      lastSuccessAt: null,
      sizeBytes: null,
      failureCode: null,
    });
  });

  it('reads a status file a few minutes ahead and bounds intervalHours to a sane maximum', async () => {
    const owner = await setup();
    // Inside the ten minute tolerance: a clock a little ahead is not a broken file.
    await writeStatus({
      schemaVersion: 1,
      intervalHours: 24,
      lastAttempt: attempt('ok', -5),
      lastSuccess: success(-5),
      failureCode: null,
    });
    const fresh = await statusOf(owner);
    expect(fresh.state).toBe('ok');
    expect(typeof fresh.lastSuccessAt).toBe('string');

    // Past a year of days staleness cannot mean anything: the file is refused.
    await writeStatus({
      schemaVersion: 1,
      intervalHours: 8785,
      lastAttempt: attempt('ok'),
      lastSuccess: success(),
      failureCode: null,
    });
    expect((await statusOf(owner)).state).toBe('unknown');
  });

  it('answers unknown for an invalid file instead of guessing or failing', async () => {
    const owner = await setup();
    const invalid: readonly unknown[] = [
      'no es json',
      '{"schemaVersion":1}',
      {
        ...{
          schemaVersion: 1,
          intervalHours: 24,
          lastAttempt: attempt('ok'),
          lastSuccess: null,
          failureCode: null,
        },
        falla: 'x',
      },
      {
        schemaVersion: 2,
        intervalHours: 24,
        lastAttempt: attempt('ok'),
        lastSuccess: success(),
        failureCode: null,
      },
      {
        schemaVersion: 1,
        intervalHours: 24,
        lastAttempt: { at: 'ayer', result: 'ok' },
        lastSuccess: success(),
        failureCode: null,
      },
    ];

    for (const content of invalid) {
      await writeStatus(content);
      const response = await backupStatus(owner);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        state: 'unknown',
        lastAttemptAt: null,
        lastSuccessAt: null,
        sizeBytes: null,
        failureCode: null,
      });
    }
  });
});

describe('backup status answer shape (S48, S51)', () => {
  it('answers exactly the contract fields and never a path, a checksum or a credential', async () => {
    const owner = await setup();
    await writeStatus({
      schemaVersion: 1,
      intervalHours: 24,
      lastAttempt: attempt('ok'),
      lastSuccess: success(),
      failureCode: null,
    });

    const response = await backupStatus(owner);
    expect(Object.keys(response.body as object).sort()).toEqual(RESPONSE_KEYS);
    const raw = JSON.stringify(response.body);
    expect(raw).not.toContain(SHA256);
    expect(raw).not.toContain('mipyme-20261202T030000Z.dump');
    expect(raw).not.toContain(statusPath);
    expect(raw).not.toContain(OWNER.password);
    expect(raw).not.toContain('argon2id');
  });

  it('never echoes what an out-of-contract file carries', async () => {
    const owner = await setup();
    // A file the writer would never produce: the reader refuses it whole, so a
    // stray secret in it cannot travel back through the endpoint.
    await writeStatus({
      schemaVersion: 1,
      intervalHours: 24,
      lastAttempt: attempt('failed'),
      lastSuccess: null,
      failureCode: 'unexpected',
      password: 'secreto que no debe salir',
    });

    const response = await backupStatus(owner);
    expect(response.status).toBe(200);
    expect((response.body as BackupStatusResponse).state).toBe('unknown');
    expect(JSON.stringify(response.body)).not.toContain('secreto que no debe salir');
  });

  it('keeps the rest of the API serving while the status file is oversized', async () => {
    const owner = await setup();
    // A file past the cap stands for a volume that holds something else: the read
    // is bounded, so it answers unknown instead of reading it or timing out.
    await writeStatus('x'.repeat(200 * 1024));

    expect((await statusOf(owner)).state).toBe('unknown');

    // The panel keeps working: the same cookie still resolves its session.
    const session = await request('GET', IDENTITY_PATHS.session, { cookie: owner });
    expect(session.status).toBe(200);
  });

  it('reads a file the status volume mounts at the documented default path', () => {
    expect(BACKUP_STATUS_DEFAULT_FILE_PATH).toBe('/backup-status/status.json');
  });
});
