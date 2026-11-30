import {
  IDENTITY_ERROR_MESSAGES,
  IDENTITY_PATHS,
  identityUserPath,
  type ApiErrorEnvelope,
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
 * Logins that overlap a revoking action (S12, S13, S14). A trigger holds the
 * login right before it stores its session, so the interleaving is fixed.
 */
const COOKIE_NAME = 'mipyme_session';
const OWNER = {
  businessName: 'Bodega La Esquina',
  ownerFullName: 'Ana Pérez',
  username: 'ana',
  password: 'frase segura 123',
};
const OLD_PASSWORD = 'clave cajera 123';
const NEW_PASSWORD = 'clave nueva 456';

let app: TestApp;
let db: IntegrationDatabase;

beforeEach(async () => {
  db = await startIntegrationDatabase();
  await db.migrate();
  app = await bootTestApp(testConfig({ databaseUrl: db.databaseUrl, logLevel: 'error' }));
});

afterEach(async () => {
  await app.close();
  await db.close();
});

async function request(
  method: string,
  path: string,
  options: { body?: unknown; cookie?: string } = {},
): Promise<HttpResponse> {
  return await getJson(`${app.baseUrl}${path}`, {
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
  return header?.split(';')[0] ?? '';
}

async function arrange(): Promise<{ owner: string; userId: string }> {
  const owner = cookieOf(await request('POST', IDENTITY_PATHS.setup, { body: OWNER }));
  const created = await request('POST', IDENTITY_PATHS.users, {
    cookie: owner,
    body: { fullName: 'Carla', username: 'carla', role: 'cashier', password: OLD_PASSWORD },
  });
  expect(created.status).toBe(201);
  return { owner, userId: (created.body as UserResponse).user.id };
}

const login = async (password: string): Promise<HttpResponse> =>
  await request('POST', IDENTITY_PATHS.login, { body: { username: 'carla', password } });

/** Makes the next session inserts wait one second inside their transaction. */
async function holdSessionInserts(): Promise<void> {
  await db.query(
    `create function "${db.schema}".hold_session() returns trigger language plpgsql
       as $$ begin perform pg_sleep(1); return new; end $$`,
  );
  await db.query(
    `create trigger hold_session before insert on "${db.schema}".identity_session
       for each row execute function "${db.schema}".hold_session()`,
  );
}

async function loginIsHeld(): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt++) {
    // Scoped to this run's schema (S33): the sleeping insert holds a lock on it,
    // so a sleep of another schema cannot be mistaken for this test's.
    const held = await db.query(
      `select 1
         from pg_stat_activity a
         join pg_locks l on l.pid = a.pid and l.granted
         join pg_class c on c.oid = l.relation
         join pg_namespace n on n.oid = c.relnamespace
        where a.datname = current_database()
          and a.wait_event = 'PgSleep'
          and n.nspname = $1
          and c.relname = 'identity_session'`,
      [db.schema],
    );
    if ((held.rowCount ?? 0) > 0) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('el ingreso nunca llegó a guardar su sesión');
}

async function expectNoUsableSession(attempt: HttpResponse): Promise<void> {
  expect([200, 401]).toContain(attempt.status);
  if (attempt.status === 200) {
    const session = await request('GET', IDENTITY_PATHS.session, { cookie: cookieOf(attempt) });
    expect(session.status).toBe(401);
  }
}

describe('logins that overlap a revoking action (S13, S14)', () => {
  it('leaves no usable session of the old password after a manager reset', async () => {
    const { owner, userId } = await arrange();
    await holdSessionInserts();
    const pending = login(OLD_PASSWORD);
    await loginIsHeld();

    const reset = await request('POST', identityUserPath(userId, 'password'), {
      cookie: owner,
      body: { password: NEW_PASSWORD },
    });

    expect(reset.status).toBe(200);
    await expectNoUsableSession(await pending);
  });

  it('leaves no session that comes back to life after deactivate and reactivate', async () => {
    const { owner, userId } = await arrange();
    await holdSessionInserts();
    const pending = login(OLD_PASSWORD);
    await loginIsHeld();

    const off = await request('POST', identityUserPath(userId, 'deactivate'), { cookie: owner });
    const attempt = await pending;
    const on = await request('POST', identityUserPath(userId, 'reactivate'), { cookie: owner });

    expect([off.status, on.status]).toEqual([200, 200]);
    await expectNoUsableSession(attempt);
  });

  it('changes the own password and revokes the login in flight instead of deadlocking', async () => {
    await arrange();
    const current = cookieOf(await login(OLD_PASSWORD));
    await holdSessionInserts();
    const pending = login(OLD_PASSWORD);
    await loginIsHeld();

    const change = await request('POST', IDENTITY_PATHS.ownPassword, {
      cookie: current,
      body: { currentPassword: OLD_PASSWORD, newPassword: NEW_PASSWORD },
    });

    expect(change.status).toBe(200);
    await expectNoUsableSession(await pending);
  });
});

describe('malformed target ids (S12)', () => {
  it.each([
    ['PATCH', undefined, { fullName: 'Zoe', role: 'cashier' }],
    ['POST', 'deactivate', undefined],
    ['POST', 'reactivate', undefined],
    ['POST', 'password', { password: NEW_PASSWORD }],
  ] as const)('answers 404 to %s %s of an id that is not a uuid', async (method, action, body) => {
    const { owner } = await arrange();

    const response = await request(method, identityUserPath('abc', action), {
      cookie: owner,
      body,
    });

    expect(response.status).toBe(404);
    expect((response.body as ApiErrorEnvelope).error.message).toBe(
      IDENTITY_ERROR_MESSAGES.userNotFound,
    );
  });
});
