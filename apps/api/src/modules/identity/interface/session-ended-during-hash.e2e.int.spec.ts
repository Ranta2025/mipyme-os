import { IDENTITY_PATHS, identityUserPath, type UserResponse } from '@mipyme-os/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
import { PASSWORD_HASHER, type PasswordHasher } from '../domain/ports/password-hasher.port';

/**
 * A request whose session ends while it hashes (S13, S19, S23, S28).
 *
 * Since S23 a password is verified and hashed with **no** unit of work open, so
 * the request spends ~100 ms in argon2 with nothing locked. In that window a
 * logout, a role change, a deactivation or a reset can revoke the session that
 * made the request. The rule of S13 is that a session of a state that no longer
 * exists writes nothing and answers like any ended session, so the unit that
 * stores the hash re-reads the session of the request before writing it.
 *
 * The window is made deterministic instead of raced with sleeps: the next hash of
 * the running API is held until the test releases it, so the revoking action
 * always commits while the request is inside argon2 and the assertion never
 * depends on which answer arrived first.
 */
const OWNER = {
  businessName: 'Bodega La Esquina',
  ownerFullName: 'Ana Pérez',
  username: 'ana',
  password: 'frase segura 123',
};
const BETO = { fullName: 'Beto', username: 'beto', password: 'clave de beto 123' };
const JEFA = { fullName: 'Jefa', username: 'jefa', password: 'clave de jefa 123' };
const NEW_PASSWORD = 'otra clave 456789';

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

function send(
  method: string,
  path: string,
  body: unknown,
  cookie?: string,
  address = '10.0.0.1',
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

const cookieOf = (response: HttpResponse): string =>
  (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

const login = (username: string, password: string): Promise<HttpResponse> =>
  send('POST', IDENTITY_PATHS.login, { username, password }, undefined, '10.0.0.2');

/** The hash queue of the running API: the same instance every use case uses. */
function hasher(): PasswordHasher {
  return app.handle.app.get<PasswordHasher>(PASSWORD_HASHER);
}

/**
 * Holds the next password hash of the running API until `release()` is called, and
 * resolves `started` once the request is inside it: argon2 then runs with no unit
 * of work open (S23), which is the window these races are about. Every call after
 * the release goes through untouched.
 */
function holdNextHash(target: PasswordHasher): {
  readonly started: Promise<void>;
  readonly release: () => void;
} {
  let release: () => void = () => undefined;
  let started: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const wasStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  const hash = target.hash.bind(target);
  target.hash = async (password, options) => {
    started();
    await held;
    return await hash(password, options);
  };
  return { started: wasStarted, release: () => release() };
}

async function seed(): Promise<{
  owner: string;
  betoId: string;
  beto: string;
  jefaId: string;
  jefa: string;
}> {
  const owner = cookieOf(await send('POST', IDENTITY_PATHS.setup, OWNER));
  const created = await send('POST', IDENTITY_PATHS.users, { ...BETO, role: 'cashier' }, owner);
  expect(created.status).toBe(201);
  const betoId = (created.body as UserResponse).user.id;
  const beto = cookieOf(await login(BETO.username, BETO.password));

  const admin = await send('POST', IDENTITY_PATHS.users, { ...JEFA, role: 'admin' }, owner);
  expect(admin.status).toBe(201);
  const jefaId = (admin.body as UserResponse).user.id;
  const jefa = cookieOf(await login(JEFA.username, JEFA.password));
  return { owner, betoId, beto, jefaId, jefa };
}

/** The sessions of one user, to prove nothing was left usable. */
async function liveSessions(userId: string): Promise<number> {
  const rows = await db.query<{ total: number }>(
    `select count(*)::int as total from "${db.schema}".identity_session
      where user_id = $1 and revoked_at is null`,
    [userId],
  );
  return rows.rows[0]?.total ?? 0;
}

/** The audit events of one request path, to prove it wrote nothing. */
async function events(): Promise<readonly string[]> {
  const rows = await db.query<{ event: string }>(
    `select event from "${db.schema}".identity_audit_log order by occurred_at, event`,
  );
  return rows.rows.map((row) => row.event);
}

/** A deactivation and its reactivation: the two units that revoke the sessions. */
async function deactivateAndReactivate(owner: string, userId: string): Promise<void> {
  const off = await send('POST', identityUserPath(userId, 'deactivate'), undefined, owner);
  expect(off.status).toBe(200);
  const on = await send('POST', identityUserPath(userId, 'reactivate'), undefined, owner);
  expect(on.status).toBe(200);
}

describe('an own password change whose session ends while the new password hashes (S13)', () => {
  it('answers 401 when a logout ended the session during the hash', async () => {
    const { beto, betoId } = await seed();
    const gate = holdNextHash(hasher());

    const change = send(
      'POST',
      IDENTITY_PATHS.ownPassword,
      { currentPassword: BETO.password, newPassword: NEW_PASSWORD },
      beto,
    );
    await gate.started;
    const logout = await send('POST', IDENTITY_PATHS.logout, undefined, beto);
    expect(logout.status).toBe(200);
    gate.release();

    const result = await change;
    expect(result.status).toBe(401);
    // Nothing was written: every session of the user is ended and the old password
    // still works.
    expect(await liveSessions(betoId)).toBe(0);
    expect(await events()).not.toContain('own_password_changed');
    expect((await login(BETO.username, BETO.password)).status).toBe(200);
  });

  it('answers 401 when a role change revoked the session during the hash', async () => {
    const { owner, beto, betoId } = await seed();
    const gate = holdNextHash(hasher());

    const change = send(
      'POST',
      IDENTITY_PATHS.ownPassword,
      { currentPassword: BETO.password, newPassword: NEW_PASSWORD },
      beto,
    );
    await gate.started;
    const role = await send(
      'PATCH',
      identityUserPath(betoId),
      { fullName: BETO.fullName, role: 'warehouse' },
      owner,
    );
    expect(role.status).toBe(200);
    gate.release();

    const result = await change;
    expect(result.status).toBe(401);
    expect(await liveSessions(betoId)).toBe(0);
    expect(await events()).not.toContain('own_password_changed');
    expect((await login(BETO.username, BETO.password)).status).toBe(200);
  });

  it('changes the password when nothing revoked the session during the hash (control)', async () => {
    const { beto } = await seed();
    const gate = holdNextHash(hasher());

    const change = send(
      'POST',
      IDENTITY_PATHS.ownPassword,
      { currentPassword: BETO.password, newPassword: NEW_PASSWORD },
      beto,
    );
    await gate.started;
    gate.release();

    const result = await change;
    expect(result.status).toBe(200);
    expect((await login(BETO.username, NEW_PASSWORD)).status).toBe(200);
  });
});

describe('a manager action whose session ends while the password hashes (S13, S19)', () => {
  it('answers 401 to a create when a deactivation and reactivation revoked the manager session', async () => {
    const { owner, jefaId, jefa } = await seed();
    const gate = holdNextHash(hasher());

    const create = send(
      'POST',
      IDENTITY_PATHS.users,
      { fullName: 'Intruso', username: 'intruso', role: 'cashier', password: 'clave intrusa 123' },
      jefa,
    );
    await gate.started;
    await deactivateAndReactivate(owner, jefaId);
    gate.release();

    const result = await create;
    expect(result.status).toBe(401);
    // Nothing was written: the user does not exist and nothing was audited.
    const list = await send('GET', IDENTITY_PATHS.users, undefined, owner);
    const usernames = (list.body as { users: UserResponse['user'][] }).users.map(
      (user) => user.username,
    );
    expect(usernames).not.toContain('intruso');
    expect(await events()).toContain('user_reactivated');
    expect((await events()).filter((event) => event === 'user_created')).toHaveLength(2);
  });

  it('answers 401 to a reset when a deactivation and reactivation revoked the manager session', async () => {
    const { owner, betoId, jefaId, jefa } = await seed();
    const gate = holdNextHash(hasher());

    const reset = send(
      'POST',
      identityUserPath(betoId, 'password'),
      { password: 'clave intrusa 123' },
      jefa,
    );
    await gate.started;
    await deactivateAndReactivate(owner, jefaId);
    gate.release();

    const result = await reset;
    expect(result.status).toBe(401);
    // The target keeps its password and nothing was audited.
    expect((await login(BETO.username, BETO.password)).status).toBe(200);
    expect((await login(BETO.username, 'clave intrusa 123')).status).toBe(401);
    expect(await events()).not.toContain('user_password_reset');
  });
});
