import { IDENTITY_PATHS } from '@mipyme-os/contracts';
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

import { NodeArgon2PasswordHasher } from './infrastructure/node-argon2-password-hasher';

const OWNER = {
  businessName: 'Bodega',
  ownerFullName: 'Ana',
  username: 'ana',
  password: 'frase segura 123',
};

let app: TestApp;
let db: IntegrationDatabase;

beforeEach(async () => {
  db = await startIntegrationDatabase();
  await db.migrate();
  app = await bootTestApp(testConfig({ databaseUrl: db.databaseUrl, loginMaxFailures: 5 }));
});

afterEach(async () => {
  await app.close();
  await db.close();
  vi.restoreAllMocks();
});

async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return await getJson(`${app.baseUrl}${path}`, {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function captureOutput(): () => string {
  const chunks: string[] = [];
  for (const stream of [process.stdout, process.stderr]) {
    vi.spyOn(stream, 'write').mockImplementation((chunk: unknown) => {
      chunks.push(String(chunk));
      return true;
    });
  }
  return () => chunks.join('');
}

const cookieOf = (response: HttpResponse): string =>
  response.headers.getSetCookie()[0]?.split(';')[0] ?? '';

describe('S3 throttle under concurrency', () => {
  it('never evaluates more passwords than the limit in a parallel burst', async () => {
    await post(IDENTITY_PATHS.setup, OWNER);
    const results = await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        post(IDENTITY_PATHS.login, { username: 'ana', password: `wrong-${i}` }),
      ),
    );
    expect(results.filter((r) => r.status === 401).length).toBeLessThanOrEqual(5);
    expect(results.filter((r) => r.status >= 500)).toEqual([]);
  });
});

describe('S23 a burst does not spend argon2 on refused attempts', () => {
  it('verifies at most the budget of the window and audits one refused row per attempt', async () => {
    await post(IDENTITY_PATHS.setup, OWNER);
    const verify = vi.spyOn(NodeArgon2PasswordHasher.prototype, 'verify');

    const results = await Promise.all(
      Array.from({ length: 60 }, () =>
        post(IDENTITY_PATHS.login, { username: 'ana', password: 'mala' }),
      ),
    );
    const statuses = results.map((response) => response.status);
    const refused = statuses.filter((status) => status === 429).length;
    const wrongPassword = statuses.filter((status) => status === 401).length;

    expect(statuses.filter((status) => status >= 500)).toEqual([]);
    expect(refused + wrongPassword).toBe(60);
    // S23: the burst reaches argon2 at most as many times as the limit allows,
    // never once per attempt.
    expect(verify.mock.calls.length).toBeLessThanOrEqual(5);
    expect(wrongPassword).toBeLessThanOrEqual(5);

    // S24: one row per refused attempt, and the refusals never extend the limit.
    const rows = await db.query<{ event: string; total: number }>(
      `select event, count(*)::int as total from identity_audit_log
        where event in ('login_failed', 'attempt_throttled')
        group by event`,
    );
    const byEvent = Object.fromEntries(rows.rows.map((row) => [row.event, row.total]));
    expect(byEvent['login_failed']).toBe(wrongPassword);
    expect(byEvent['attempt_throttled']).toBe(refused);
  });

  it('answers a session read and another username while the burst runs', async () => {
    const cookie = cookieOf(await post(IDENTITY_PATHS.setup, OWNER));

    // The burst goes first; its refusal is what must not hold connections.
    const burst = Array.from({ length: 120 }, () =>
      post(IDENTITY_PATHS.login, { username: 'ana', password: 'mala' }),
    );

    const startedAt = Date.now();
    const session = await getJson(`${app.baseUrl}${IDENTITY_PATHS.session}`, {
      headers: { cookie },
    });
    const otherUser = await post(IDENTITY_PATHS.login, {
      username: 'beto',
      password: 'mala',
    });
    const elapsed = Date.now() - startedAt;

    expect(session.status).toBe(200);
    // Another username shares the address bucket of the burst: 401 or 429 are
    // both answers, a 500 or a hang is not (S23).
    expect([401, 429]).toContain(otherUser.status);
    expect(elapsed).toBeLessThan(5_000);

    const bursted = await Promise.all(burst);
    expect(bursted.filter((response) => response.status >= 500)).toEqual([]);
  });
});

describe('S3 the address cannot be chosen by the client', () => {
  it('ignores X-Real-IP from a peer that is not the trusted proxy', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 8; i += 1) {
      statuses.push(
        (
          await post(
            IDENTITY_PATHS.login,
            // A well-formed username (S25 rejects the shape before the throttle):
            // what is rotated is the address header, not the name.
            { username: `usuario${i}`, password: 'x' },
            { 'x-real-ip': `10.0.0.${i}` },
          )
        ).status,
      );
    }
    expect(statuses.slice(5)).toEqual([429, 429, 429]);
  });
});

describe('S5 foreign origin', () => {
  it('refuses the same host on another port', async () => {
    const cookie = cookieOf(await post(IDENTITY_PATHS.setup, OWNER));
    const response = await post(IDENTITY_PATHS.logout, {}, { cookie, origin: 'http://127.0.0.1:1' });
    expect(response.status).toBe(403);
  });
});

describe('S6 secrets in errors and logs', () => {
  it('does not echo a malformed body that carries a password', async () => {
    await app.close();
    const output = captureOutput();
    app = await bootTestApp(testConfig({ databaseUrl: db.databaseUrl, logLevel: 'debug' }));
    const response = await post(IDENTITY_PATHS.login, '{"password":Hunter2SECRET}');
    const logs = output();
    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).not.toContain('Hunter2');
    expect(logs).not.toContain('Hunter2');
  });

  it('does not log the password hash when the user insert fails', async () => {
    await app.close();
    const output = captureOutput();
    app = await bootTestApp(testConfig({ databaseUrl: db.databaseUrl, logLevel: 'debug' }));
    await post(IDENTITY_PATHS.setup, { ...OWNER, ownerFullName: 'Ana\u0000' });
    const logs = output();
    expect(logs).toContain('http.error');
    expect(logs).not.toContain('$argon2id$');
  });

  it('does not log the session token hash when the lookup fails', async () => {
    const cookie = cookieOf(await post(IDENTITY_PATHS.setup, OWNER));
    const { rows } = await db.query<{ token_hash: string }>('select token_hash from identity_session');
    const hash = rows[0]?.token_hash ?? '';
    await app.close();
    const output = captureOutput();
    app = await bootTestApp(testConfig({ databaseUrl: db.databaseUrl, logLevel: 'debug' }));
    await db.query('alter table identity_session rename to identity_session_x');
    await getJson(`${app.baseUrl}${IDENTITY_PATHS.session}`, { headers: { cookie } });
    const logs = output();
    expect(logs).toContain('http.error');
    expect(logs).not.toContain(hash);
  });
});

describe('S3 user enumeration by timing', () => {
  it.each(['nobody', 'ana'])('spends one password verification for %s', async (username) => {
    await post(IDENTITY_PATHS.setup, OWNER);
    const verify = vi.spyOn(NodeArgon2PasswordHasher.prototype, 'verify');
    await post(IDENTITY_PATHS.login, { username, password: 'wrong' });
    expect(verify).toHaveBeenCalledTimes(1);
  });
});
