import {
  IDENTITY_ERROR_MESSAGES,
  IDENTITY_PATHS,
  type ApiErrorEnvelope,
  type SessionResponse,
  type SetupStatusResponse,
} from '@mipyme-os/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bootTestApp,
  getJson,
  testConfig,
  type HttpResponse,
  type TestApp,
} from '../../platform/testing/app-harness.test-support';
import {
  type IntegrationDatabase,
  startIntegrationDatabase,
} from '../../platform/testing/integration-database.test-support';

/**
 * The identity endpoints over real HTTP on a real PostgreSQL (S2-S7).
 *
 * Everything here runs against the throwaway schema of the integration harness,
 * with the real migrations applied, so the unique constraints, the append-only
 * audit table and the two concurrent setups are the server's, not a fake's.
 */

const COOKIE_NAME = 'mipyme_session';
const SETUP_BODY = {
  businessName: 'Bodega La Esquina',
  ownerFullName: 'Ana Pérez',
  username: 'ana',
  password: 'frase segura 123',
};

let app: TestApp | undefined;
let target: IntegrationDatabase | undefined;

beforeEach(async () => {
  target = await startIntegrationDatabase();
  await target.migrate();
  app = await bootTestApp(
    testConfig({ databaseUrl: target.databaseUrl, loginMaxFailures: 3, logLevel: 'error' }),
  );
});

afterEach(async () => {
  await app?.close();
  await target?.close();
  app = undefined;
  target = undefined;
  vi.restoreAllMocks();
});

function baseUrl(): string {
  if (app === undefined) {
    throw new Error('la aplicación no está levantada');
  }
  return app.baseUrl;
}

function url(path: string): string {
  return `${baseUrl()}${path}`;
}

async function post(
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<HttpResponse> {
  return await getJson(url(path), {
    method: 'POST',
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { 'content-type': 'application/json', ...headers },
  });
}

/** The `name=value` pair of the session cookie, ready to send back. */
function sessionCookie(response: HttpResponse): string {
  const header = response.headers
    .getSetCookie()
    .find((candidate) => candidate.startsWith(`${COOKIE_NAME}=`));
  if (header === undefined) {
    throw new Error('la respuesta no trae la cookie de sesión');
  }
  return header.split(';')[0] ?? '';
}

function setCookieHeader(response: HttpResponse): string {
  const header = response.headers
    .getSetCookie()
    .find((candidate) => candidate.startsWith(`${COOKIE_NAME}=`));
  if (header === undefined) {
    throw new Error('la respuesta no trae la cookie de sesión');
  }
  return header;
}

async function setup(headers: Record<string, string> = {}): Promise<HttpResponse> {
  return await post(IDENTITY_PATHS.setup, SETUP_BODY, headers);
}

async function login(password = SETUP_BODY.password): Promise<HttpResponse> {
  return await post(IDENTITY_PATHS.login, { username: SETUP_BODY.username, password });
}

/**
 * A cashier created through the users API and then deactivated through it.
 *
 * S11 keeps the owner active in the database, so the inactive-login case of S3
 * cannot use the owner any more: it needs a non-owner row that was deactivated by
 * a manager, exactly like the panel does it.
 */
const INACTIVE_CASHIER = {
  fullName: 'Carla Cajera',
  username: 'carla',
  role: 'cashier',
  password: 'clave cajera 123',
};

async function deactivateCashier(ownerCookie: string): Promise<typeof INACTIVE_CASHIER> {
  const created = await post(IDENTITY_PATHS.users, INACTIVE_CASHIER, { cookie: ownerCookie });
  if (created.status !== 201) {
    throw new Error(`no se pudo crear la cajera: ${created.status}`);
  }
  const userId = (created.body as { user: { id: string } }).user.id;
  const deactivated = await post(
    IDENTITY_PATHS.userDeactivate.replace(':userId', userId),
    undefined,
    { cookie: ownerCookie },
  );
  if (deactivated.status !== 200) {
    throw new Error(`no se pudo desactivar la cajera: ${deactivated.status}`);
  }
  return INACTIVE_CASHIER;
}

function errorOf(response: HttpResponse): ApiErrorEnvelope['error'] {
  return (response.body as ApiErrorEnvelope).error;
}

describe('first run (S2)', () => {
  it('reports that setup is required, and is public', async () => {
    const response = await getJson(url(IDENTITY_PATHS.setupStatus));

    expect(response.status).toBe(200);
    expect(response.body).toEqual<SetupStatusResponse>({ setupRequired: true });
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it('creates the business and the owner in one transaction and signs the owner in', async () => {
    const response = await setup();

    expect(response.status).toBe(201);
    const session = response.body as SessionResponse;
    expect(session).toEqual({
      user: {
        id: expect.any(String) as string,
        fullName: 'Ana Pérez',
        username: 'ana',
        role: 'owner',
      },
      business: { id: expect.any(String) as string, name: 'Bodega La Esquina' },
    });
    expect(setCookieHeader(response)).toContain('HttpOnly');
    expect(setCookieHeader(response)).toContain('SameSite=Lax');

    const status = await getJson(url(IDENTITY_PATHS.setupStatus));
    expect(status.body).toEqual({ setupRequired: false });

    const current = await getJson(url(IDENTITY_PATHS.session), {
      headers: { cookie: sessionCookie(response) },
    });
    expect(current.status).toBe(200);
    expect(current.body).toEqual(session);

    const businesses = await target?.query<{ total: number }>(
      'select count(*)::int as total from business',
    );
    expect(businesses?.rows[0]?.total).toBe(1);
    const users = await target?.query<{ total: number; role: string; is_active: boolean }>(
      'select count(*)::int as total, min(role) as role, bool_and(is_active) as is_active from identity_user',
    );
    expect(users?.rows[0]).toMatchObject({ total: 1, role: 'owner', is_active: true });
    const audit = await target?.query<{ event: string }>('select event from identity_audit_log');
    expect(audit?.rows.map((row) => row.event)).toEqual(['setup']);
  });

  it('stores only the hash of the token that the browser receives (S4, S6)', async () => {
    const response = await setup();
    const token = sessionCookie(response).slice(`${COOKIE_NAME}=`.length);

    const sessions = await target?.query<{ token_hash: string }>(
      'select token_hash from identity_session',
    );

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(sessions?.rows[0]?.token_hash).not.toContain(token);
    expect(JSON.stringify(response.body)).not.toContain(token);
  });

  it('refuses the second setup with 409 and the contract message', async () => {
    await setup();

    const second = await setup();

    expect(second.status).toBe(409);
    expect(errorOf(second)).toMatchObject({
      code: 'CONFLICT',
      message: IDENTITY_ERROR_MESSAGES.setupAlreadyCompleted,
    });
    const businesses = await target?.query<{ total: number }>(
      'select count(*)::int as total from business',
    );
    expect(businesses?.rows[0]?.total).toBe(1);
  });

  // End-to-end shape of the race. A second request can also arrive after the first
  // one committed, and then the "is the install empty?" read is what refuses it, so
  // this test proves the answer a browser gets, not that the constraint fired.
  // `postgres-business.repository.int.spec.ts` proves that part deterministically,
  // with two overlapping transactions.
  it('lets exactly one of two concurrent setups win (unique constraint + transaction)', async () => {
    const [first, second] = await Promise.all([setup(), setup()]);

    expect([first.status, second.status].sort()).toEqual([201, 409]);
    const loser = first.status === 409 ? first : second;
    expect(errorOf(loser)).toMatchObject({
      code: 'CONFLICT',
      message: IDENTITY_ERROR_MESSAGES.setupAlreadyCompleted,
    });

    const businesses = await target?.query<{ total: number }>(
      'select count(*)::int as total from business',
    );
    expect(businesses?.rows[0]?.total).toBe(1);
    const users = await target?.query<{ total: number }>(
      'select count(*)::int as total from identity_user',
    );
    expect(users?.rows[0]?.total).toBe(1);
    const sessions = await target?.query<{ total: number }>(
      'select count(*)::int as total from identity_session',
    );
    expect(sessions?.rows[0]?.total).toBe(1);
  });
});

describe('login (S3)', () => {
  it('signs in ignoring the case of the username and sets a fresh session cookie', async () => {
    await setup();

    const response = await post(IDENTITY_PATHS.login, {
      username: 'ANA',
      password: SETUP_BODY.password,
    });

    expect(response.status).toBe(200);
    expect((response.body as SessionResponse).user.username).toBe('ana');
    const current = await getJson(url(IDENTITY_PATHS.session), {
      headers: { cookie: sessionCookie(response) },
    });
    expect(current.status).toBe(200);
    const audit = await target?.query<{ event: string }>(
      'select event from identity_audit_log order by occurred_at',
    );
    expect(audit?.rows.map((row) => row.event)).toEqual(['setup', 'login_succeeded']);
  });

  it('answers a wrong user, a wrong password and an inactive user with the same 401 and message', async () => {
    const owner = await setup();
    const cashier = await deactivateCashier(sessionCookie(owner));

    const wrongUser = await post(IDENTITY_PATHS.login, {
      username: 'nadie',
      password: 'lo que sea',
    });
    const wrongPassword = await login('otra clave');
    const inactive = await post(IDENTITY_PATHS.login, {
      username: cashier.username,
      password: cashier.password,
    });

    for (const response of [wrongUser, wrongPassword, inactive]) {
      expect(response.status).toBe(401);
      expect(errorOf(response)).toMatchObject({
        code: 'UNAUTHORIZED',
        message: IDENTITY_ERROR_MESSAGES.invalidCredentials,
      });
      expect(response.headers.getSetCookie()).toEqual([]);
    }
    expect(errorOf(wrongPassword)).toMatchObject({
      code: errorOf(wrongUser).code,
      message: errorOf(wrongUser).message,
    });
    expect(errorOf(inactive)).toMatchObject({
      code: errorOf(wrongUser).code,
      message: errorOf(wrongUser).message,
    });

    const failed = await target?.query<{ total: number }>(
      `select count(*)::int as total from identity_audit_log where event = 'login_failed'`,
    );
    expect(failed?.rows[0]?.total).toBe(3);
  });

  it('stores one attempt_throttled row per throttled attempt, with its business, and never counts it (S24)', async () => {
    await setup();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await login('otra clave')).status).toBe(401);
    }

    const throttled = [await login(), await login()];
    expect(throttled.map((response) => response.status)).toEqual([429, 429]);

    const rows = await target?.query<{ event: string; total: number }>(
      `select event, count(*)::int as total from identity_audit_log
        where event in ('login_failed', 'attempt_throttled')
        group by event`,
    );
    const byEvent = Object.fromEntries((rows?.rows ?? []).map((row) => [row.event, row.total]));
    // The refusals are their own event: one row each, and the three failures of
    // the window are still three (the refusal does not extend the limit).
    expect(byEvent['login_failed']).toBe(3);
    expect(byEvent['attempt_throttled']).toBe(2);

    const refused = await target?.query<{
      business_id: string | null;
      username: string | null;
      address: string | null;
      actor_user_id: string | null;
    }>(
      `select business_id, username, address, actor_user_id from identity_audit_log
        where event = 'attempt_throttled'`,
    );
    for (const row of refused?.rows ?? []) {
      expect(row.business_id).not.toBeNull();
      expect(row.username).toBe(SETUP_BODY.username);
      expect(row.address).not.toBeNull();
      expect(row.actor_user_id).toBeNull();
    }
  });

  it('audits a failed login of an unknown username without a business (S24)', async () => {
    await setup();

    const failed = await post(IDENTITY_PATHS.login, { username: 'nadie', password: 'lo que sea' });
    expect(failed.status).toBe(401);

    const rows = await target?.query<{
      business_id: string | null;
      actor_user_id: string | null;
      address: string | null;
    }>(
      `select business_id, actor_user_id, address from identity_audit_log
        where event = 'login_failed' and username = 'nadie'`,
    );
    expect(rows?.rows).toHaveLength(1);
    expect(rows?.rows[0]?.business_id).toBeNull();
    expect(rows?.rows[0]?.actor_user_id).toBeNull();
    expect(rows?.rows[0]?.address).not.toBeNull();
  });

  it('throttles repeated failures with 429 and does not reveal whether the account exists', async () => {
    await setup();

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const failed = await login('otra clave');
      expect(failed.status).toBe(401);
    }

    const throttled = await login();

    expect(throttled.status).toBe(429);
    expect(errorOf(throttled).code).toBe('TOO_MANY_REQUESTS');
    const sessions = await target?.query<{ total: number }>(
      'select count(*)::int as total from identity_session',
    );
    expect(sessions?.rows[0]?.total).toBe(1);
  });
});

describe('session and logout (S4, S5)', () => {
  it('requires a session on every endpoint that is not explicitly public', async () => {
    const session = await getJson(url(IDENTITY_PATHS.session));
    expect(session.status).toBe(401);
    expect(errorOf(session).code).toBe('UNAUTHORIZED');

    const logout = await post(IDENTITY_PATHS.logout);
    expect(logout.status).toBe(401);
  });

  it('revokes the session on logout and clears the cookie', async () => {
    const created = await setup();
    const cookie = sessionCookie(created);

    const logout = await post(IDENTITY_PATHS.logout, undefined, { cookie });

    expect(logout.status).toBe(200);
    expect(logout.body).toEqual({ loggedOut: true });
    expect(setCookieHeader(logout)).toContain('Max-Age=0');

    const after = await getJson(url(IDENTITY_PATHS.session), { headers: { cookie } });
    expect(after.status).toBe(401);

    const revoked = await target?.query<{ revoked_at: Date | null }>(
      'select revoked_at from identity_session',
    );
    expect(revoked?.rows[0]?.revoked_at).not.toBeNull();
    const audit = await target?.query<{ event: string }>(
      'select event from identity_audit_log order by occurred_at',
    );
    expect(audit?.rows.map((row) => row.event)).toEqual(['setup', 'logout']);
  });

  it('answers the session read with Cache-Control: no-store (S25)', async () => {
    const created = await setup();

    const current = await getJson(url(IDENTITY_PATHS.session), {
      headers: { cookie: sessionCookie(created) },
    });

    expect(current.status).toBe(200);
    // A cached copy would show a signed-in shell after logout in a shared browser
    // (S25).
    expect(current.headers.get('cache-control')).toBe('no-store');
  });

  it('answers a refused session read with Cache-Control: no-store too (S25)', async () => {
    await setup();

    const anonymous = await getJson(url(IDENTITY_PATHS.session));
    const unknown = await getJson(url(IDENTITY_PATHS.session), {
      headers: { cookie: `${COOKIE_NAME}=unknown-token` },
    });

    for (const refused of [anonymous, unknown]) {
      expect(refused.status).toBe(401);
      expect(refused.headers.get('cache-control')).toBe('no-store');
    }
  });

  it('refuses a state-changing request from a foreign origin with 403 and the contract message (S5)', async () => {
    await setup();

    const response = await login(SETUP_BODY.password);
    const foreign = await post(
      IDENTITY_PATHS.login,
      { username: SETUP_BODY.username, password: SETUP_BODY.password },
      { origin: 'http://malo.example' },
    );

    expect(response.status).toBe(200);
    expect(foreign.status).toBe(403);
    expect(errorOf(foreign)).toMatchObject({
      code: 'FORBIDDEN',
      message: IDENTITY_ERROR_MESSAGES.foreignOrigin,
    });
  });

  it('accepts the request of the app itself, whose origin is its own host', async () => {
    await setup();

    const response = await post(
      IDENTITY_PATHS.login,
      { username: SETUP_BODY.username, password: SETUP_BODY.password },
      { origin: baseUrl() },
    );

    expect(response.status).toBe(200);
  });

  it('does not apply the origin check to safe methods', async () => {
    const response = await getJson(url(IDENTITY_PATHS.setupStatus), {
      headers: { origin: 'http://malo.example' },
    });

    expect(response.status).toBe(200);
  });
});

describe('secrets (S6)', () => {
  it('never writes a password, a hash or a token to a response or a log line', async () => {
    const written: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array): boolean => {
      written.push(chunk.toString());
      return true;
    });
    await app?.close();
    app = await bootTestApp(
      testConfig({
        databaseUrl: target?.databaseUrl ?? '',
        loginMaxFailures: 3,
        logLevel: 'debug',
      }),
    );

    const created = await setup();
    const loggedIn = await login();
    const token = sessionCookie(loggedIn).slice(`${COOKIE_NAME}=`.length);
    const logs = written.join('');

    for (const text of [JSON.stringify(created.body), JSON.stringify(loggedIn.body)]) {
      expect(text).not.toContain(SETUP_BODY.password);
      expect(text).not.toContain('argon2id');
      expect(text).not.toContain(token);
    }
    expect(logs).not.toContain(SETUP_BODY.password);
    expect(logs).not.toContain('argon2id');
    expect(logs).not.toContain(token);

    const hashes = await target?.query<{ password_hash: string }>(
      'select password_hash from identity_user',
    );
    const storedHash = hashes?.rows[0]?.password_hash ?? '';
    expect(storedHash).toMatch(/^\$argon2id\$/);
    expect(storedHash).not.toContain(SETUP_BODY.password);
  });
});
