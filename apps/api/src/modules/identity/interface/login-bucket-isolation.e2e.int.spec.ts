import { IDENTITY_PATHS } from '@mipyme-os/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadAppConfig } from '../../../platform/config/app.config';
import {
  bootTestApp,
  getJson,
  testConfig,
  type HttpResponse,
  type TestApp,
} from '../../../platform/testing/app-harness.test-support';
import {
  startIntegrationDatabase,
  type IntegrationDatabase,
} from '../../../platform/testing/integration-database.test-support';

/**
 * The limit is per username and per address (S3), and what this process remembers
 * must never be wider than what the database counts (S23).
 *
 * The database counts the attempts whose username **or** address is the one of
 * the attempt, so an address can be exhausted while the username of the attempt
 * holds a single failure. Remembering both buckets in that case refuses an
 * attempt the count still allows: the owner, with the right password and from its
 * own address, would get a 429 for the rest of the window because a stranger
 * burned somebody else's address.
 */
const OWNER = {
  businessName: 'Bodega La Esquina',
  ownerFullName: 'Ana Pérez',
  username: 'ana',
  password: 'frase segura 123',
};
const WRONG = 'mala contraseña';

/** Believes X-Real-IP from the loopback peer, as the shipped proxy config does. */
const loopbackProxy = () =>
  loadAppConfig({
    DATABASE_URL: db.databaseUrl,
    IDENTITY_TRUSTED_PROXY_CIDRS: '127.0.0.0/8',
  }).trustedProxyCidrs;

let app: TestApp;
let db: IntegrationDatabase;

beforeEach(async () => {
  db = await startIntegrationDatabase();
  await db.migrate();
  app = await bootTestApp(
    testConfig({
      databaseUrl: db.databaseUrl,
      logLevel: 'error',
      loginMaxFailures: 5,
      trustedProxyCidrs: loopbackProxy(),
    }),
  );
});

afterEach(async () => {
  await app.close();
  await db.close();
});

function send(
  method: string,
  path: string,
  body: unknown,
  address: string,
  cookie?: string,
): Promise<HttpResponse> {
  return getJson(`${app.baseUrl}${path}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      'x-real-ip': address,
      ...(cookie === undefined ? {} : { cookie }),
    },
  });
}

const login = async (username: string, password: string, address: string): Promise<number> =>
  (await send('POST', IDENTITY_PATHS.login, { username, password }, address)).status;

const cookieOf = (response: HttpResponse): string =>
  (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

/** The owner signed in, plus a cashier signed in from its own address. */
async function seed(): Promise<{ owner: string; cashier: string }> {
  const setup = await send('POST', IDENTITY_PATHS.setup, OWNER, '10.0.1.9');
  expect(setup.status).toBe(201);
  const owner = cookieOf(setup);
  const created = await send(
    'POST',
    IDENTITY_PATHS.users,
    { fullName: 'Carla', username: 'carla', role: 'cashier', password: 'clave de carla 123' },
    '10.0.1.9',
    owner,
  );
  expect(created.status).toBe(201);
  const session = await send(
    'POST',
    IDENTITY_PATHS.login,
    { username: 'carla', password: 'clave de carla 123' },
    '10.0.1.9',
  );
  expect(session.status).toBe(200);
  return { owner, cashier: cookieOf(session) };
}

describe('throttle buckets are independent (S3, S23)', () => {
  it('does not lock out a username with one failure because the address was exhausted', async () => {
    await seed();

    for (const name of ['uno', 'dos', 'tres', 'cuatro']) {
      expect(await login(name, WRONG, '10.0.0.1')).toBe(401);
    }
    // Fifth failure of the attacker's address: the only failure of `ana`.
    expect(await login('ana', WRONG, '10.0.0.1')).toBe(401);

    // The owner, right password, own address: the count of the database for this
    // attempt is the single failure of `ana`, so the way in is open.
    expect(await login('ana', OWNER.password, '10.0.0.2')).toBe(200);
  });

  it('keeps the budget of a second address after an exhausted username', async () => {
    await seed();

    // `uno` is exhausted by one address; a second address that tries it is refused
    // by the username alone (S3) and must not inherit that mark for its own
    // attempts: the address keeps the budget it never spent.
    for (let index = 0; index < 5; index += 1) {
      expect(await login('uno', WRONG, '10.0.0.1')).toBe(401);
    }
    expect(await login('uno', WRONG, '10.0.0.3')).toBe(429);
    expect(await login('ana', OWNER.password, '10.0.0.3')).toBe(200);
  });

  it('does not refuse an own password change because the address of another attempt was exhausted (S22)', async () => {
    const { cashier } = await seed();

    // Four failures of other usernames burn the attacker's address.
    for (const name of ['uno', 'dos', 'tres', 'cuatro']) {
      expect(await login(name, WRONG, '10.0.0.1')).toBe(401);
    }
    // The fifth failure is the single one of `carla`: the address is exhausted
    // while the username of the change holds one failure.
    const wrong = await send(
      'POST',
      IDENTITY_PATHS.ownPassword,
      { currentPassword: WRONG, newPassword: 'clave nueva 456' },
      '10.0.0.1',
      cashier,
    );
    expect(wrong.status).toBe(400);

    // From its own address `carla` still has one failure and the address none,
    // so the change goes through instead of the 429 of a wider mark.
    const changed = await send(
      'POST',
      IDENTITY_PATHS.ownPassword,
      { currentPassword: 'clave de carla 123', newPassword: 'clave nueva 456' },
      '10.0.0.2',
      cashier,
    );
    expect(changed.status).toBe(200);
  });

  it('still refuses a username whose own failures reached the limit (S3)', async () => {
    await seed();

    for (let index = 0; index < 5; index += 1) {
      expect(await login('ana', WRONG, '10.0.1.1')).toBe(401);
    }

    // Same username, another address, right password: still 429.
    expect(await login('ana', OWNER.password, '10.0.1.2')).toBe(429);
  });
});
