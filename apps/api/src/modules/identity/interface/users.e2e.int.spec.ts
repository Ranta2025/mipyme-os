import {
  IDENTITY_ERROR_MESSAGES,
  IDENTITY_PATHS,
  identityUserPath,
  type ApiErrorEnvelope,
  type SessionResponse,
  type UserListResponse,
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
 * User management over real HTTP on a real PostgreSQL (S10-S16, S19-S22).
 *
 * Runs against the throwaway schema of the integration harness with the real
 * migrations, so the single-owner index, the append-only audit table, the
 * case-insensitive username index and the session revocation are the server's.
 */
const COOKIE_NAME = 'mipyme_session';
const OWNER_BODY = {
  businessName: 'Bodega La Esquina',
  ownerFullName: 'Ana Pérez',
  username: 'ana',
  password: 'frase segura 123',
};
const CASHIER_PASSWORD = 'clave cajera 123';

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
  options: { body?: unknown; cookie?: string; headers?: Record<string, string> } = {},
): Promise<HttpResponse> {
  return await getJson(`${baseUrl()}${path}`, {
    method,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    headers: {
      'content-type': 'application/json',
      ...(options.cookie === undefined ? {} : { cookie: options.cookie }),
      ...options.headers,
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

async function setup(): Promise<string> {
  const response = await request('POST', IDENTITY_PATHS.setup, { body: OWNER_BODY });
  expect(response.status).toBe(201);
  return cookieOf(response);
}

async function loginAs(username: string, password: string): Promise<HttpResponse> {
  return await request('POST', IDENTITY_PATHS.login, { body: { username, password } });
}

async function createCashier(owner: string, username = 'carla'): Promise<UserResponse> {
  const response = await request('POST', IDENTITY_PATHS.users, {
    cookie: owner,
    body: {
      fullName: 'Carla Nueva',
      username,
      role: 'cashier',
      password: CASHIER_PASSWORD,
    },
  });
  expect(response.status).toBe(201);
  return response.body as UserResponse;
}

function errorOf(response: HttpResponse): ApiErrorEnvelope['error'] {
  return (response.body as ApiErrorEnvelope).error;
}

describe('users over HTTP (S10, S12, S20)', () => {
  it('answers 401 without a session and 403 for a cashier without changing anything', async () => {
    const owner = await setup();
    const cashier = await createCashier(owner);
    const cashierLogin = await loginAs('carla', CASHIER_PASSWORD);
    const cashierCookie = cookieOf(cashierLogin);

    const anonymous = await request('GET', IDENTITY_PATHS.users);
    expect(anonymous.status).toBe(401);

    const list = await request('GET', IDENTITY_PATHS.users, { cookie: cashierCookie });
    expect(list.status).toBe(403);
    expect(errorOf(list)).toMatchObject({
      code: 'FORBIDDEN',
      message: IDENTITY_ERROR_MESSAGES.forbidden,
    });

    const create = await request('POST', IDENTITY_PATHS.users, {
      cookie: cashierCookie,
      body: { fullName: 'Otro', username: 'otro', role: 'cashier', password: CASHIER_PASSWORD },
    });
    expect(create.status).toBe(403);

    const users = await target?.query<{ total: number }>(
      'select count(*)::int as total from identity_user',
    );
    expect(users?.rows[0]?.total).toBe(2);
    expect(cashier.user.role).toBe('cashier');
  });

  it('lists the owner and every user of the business ordered by full name, without credentials', async () => {
    const owner = await setup();
    const created = await createCashier(owner);

    const response = await request('GET', IDENTITY_PATHS.users, { cookie: owner });

    expect(response.status).toBe(200);
    const list = response.body as UserListResponse;
    expect(list.users.map((user) => user.fullName)).toEqual(['Ana Pérez', 'Carla Nueva']);
    expect(list.users[1]).toEqual(created.user);
    expect(JSON.stringify(list)).not.toContain('argon2id');
    expect(JSON.stringify(list)).not.toContain(CASHIER_PASSWORD);
  });

  it('rejects a duplicate username ignoring case with 409 and creates exactly one row (S21)', async () => {
    const owner = await setup();
    await createCashier(owner, 'carla');

    const duplicate = await request('POST', IDENTITY_PATHS.users, {
      cookie: owner,
      body: {
        fullName: 'Otra Carla',
        username: 'CARLA',
        role: 'warehouse',
        password: CASHIER_PASSWORD,
      },
    });

    expect(duplicate.status).toBe(409);
    expect(errorOf(duplicate)).toMatchObject({
      code: 'CONFLICT',
      message: IDENTITY_ERROR_MESSAGES.usernameTaken,
    });
    expect(errorOf(duplicate).fieldErrors).toEqual([
      { field: 'username', message: IDENTITY_ERROR_MESSAGES.usernameTaken },
    ]);

    const concurrent = await Promise.all([
      request('POST', IDENTITY_PATHS.users, {
        cookie: owner,
        body: { fullName: 'Uno', username: 'nuevo', role: 'cashier', password: CASHIER_PASSWORD },
      }),
      request('POST', IDENTITY_PATHS.users, {
        cookie: owner,
        body: { fullName: 'Dos', username: 'NUEVO', role: 'cashier', password: CASHIER_PASSWORD },
      }),
    ]);
    expect(concurrent.map((response) => response.status).sort()).toEqual([201, 409]);

    const users = await target?.query<{ total: number }>(
      `select count(*)::int as total from identity_user where lower(username) in ('carla', 'nuevo')`,
    );
    expect(users?.rows[0]?.total).toBe(2);
  });

  it('refuses assigning the owner role and lets only the owner create admins (S11)', async () => {
    const owner = await setup();
    const ownerRole = await request('POST', IDENTITY_PATHS.users, {
      cookie: owner,
      body: { fullName: 'Doble', username: 'doble', role: 'owner', password: CASHIER_PASSWORD },
    });
    expect(ownerRole.status).toBe(400);
    expect(errorOf(ownerRole).fieldErrors).toEqual([
      { field: 'role', message: 'No puedes asignar ese rol.' },
    ]);

    const adminCreate = await request('POST', IDENTITY_PATHS.users, {
      cookie: owner,
      body: { fullName: 'Beto', username: 'beto', role: 'admin', password: CASHIER_PASSWORD },
    });
    expect(adminCreate.status).toBe(201);
    const adminCookie = cookieOf(await loginAs('beto', CASHIER_PASSWORD));

    const secondAdmin = await request('POST', IDENTITY_PATHS.users, {
      cookie: adminCookie,
      body: { fullName: 'Otro', username: 'otro-admin', role: 'admin', password: CASHIER_PASSWORD },
    });
    expect(secondAdmin.status).toBe(403);

    const list = await request('GET', IDENTITY_PATHS.users, { cookie: adminCookie });
    expect(list.status).toBe(200);
  });
});

describe('the owner renames itself (S11, S33)', () => {
  it('accepts the real PATCH of the owner on its own row and updates the session name', async () => {
    const owner = await setup();
    const before = await request('GET', IDENTITY_PATHS.session, { cookie: owner });
    const ownerId = (before.body as SessionResponse).user.id;

    const renamed = await request('PATCH', identityUserPath(ownerId), {
      cookie: owner,
      body: { fullName: 'Ana Renombrada', role: 'owner' },
    });

    expect(renamed.status).toBe(200);
    expect((renamed.body as UserResponse).user).toMatchObject({
      id: ownerId,
      fullName: 'Ana Renombrada',
      role: 'owner',
    });
    // The session read takes the name from the row, so the shell shows the new one
    // (S11, S33).
    const after = await request('GET', IDENTITY_PATHS.session, { cookie: owner });
    expect((after.body as SessionResponse).user.fullName).toBe('Ana Renombrada');

    const audit = await target?.query<{
      event: string;
      actor_user_id: string;
      target_user_id: string;
    }>(
      `select event, actor_user_id, target_user_id from identity_audit_log
        where event like 'user_%' order by occurred_at`,
    );
    expect(audit?.rows).toEqual([
      { event: 'user_name_changed', actor_user_id: ownerId, target_user_id: ownerId },
    ]);
  });
});

describe('the letter case of the target id (S29)', () => {
  it('normalizes the id and keeps the owner and self-management protections', async () => {
    const owner = await setup();
    const cashier = await createCashier(owner);
    const ownerId = (
      (await request('GET', IDENTITY_PATHS.session, { cookie: owner })).body as SessionResponse
    ).user.id;
    const upper = (value: string): string => value.toUpperCase();

    // The owner renaming itself through an uppercase id is still the owner.
    const renamed = await request('PATCH', identityUserPath(upper(ownerId)), {
      cookie: owner,
      body: { fullName: 'Ana en mayúsculas', role: 'owner' },
    });
    expect(renamed.status).toBe(200);
    expect((renamed.body as UserResponse).user.fullName).toBe('Ana en mayúsculas');

    // ... and deactivating itself is still the self-management refusal, not a 404.
    const self = await request('POST', identityUserPath(upper(ownerId), 'deactivate'), {
      cookie: owner,
    });
    expect(self.status).toBe(403);
    expect(errorOf(self).message).toBe(IDENTITY_ERROR_MESSAGES.selfManagement);

    // The owner protection holds for every spelling: an admin that names the owner
    // in uppercase gets the owner refusal, not a 404 and not a change.
    const admin = await request('POST', IDENTITY_PATHS.users, {
      cookie: owner,
      body: { fullName: 'Beto', username: 'beto', role: 'admin', password: CASHIER_PASSWORD },
    });
    expect(admin.status).toBe(201);
    const adminCookie = cookieOf(await loginAs('beto', CASHIER_PASSWORD));
    const onOwner = await request('PATCH', identityUserPath(upper(ownerId)), {
      cookie: adminCookie,
      body: { fullName: 'Otra', role: 'cashier' },
    });
    expect(onOwner.status).toBe(403);
    expect(errorOf(onOwner).message).toBe(IDENTITY_ERROR_MESSAGES.ownerImmutable);

    // A normal target works in uppercase too: the lookup found the row.
    const off = await request('POST', identityUserPath(upper(cashier.user.id), 'deactivate'), {
      cookie: owner,
    });
    expect(off.status).toBe(200);
    expect((off.body as UserResponse).user.isActive).toBe(false);
  });
});

describe('immediate effect of a change (S13, S16, S21)', () => {
  it('rejects the session of a deactivated user and revokes it in the same change', async () => {
    const owner = await setup();
    const cashier = await createCashier(owner);
    const cashierCookie = cookieOf(await loginAs('carla', CASHIER_PASSWORD));

    const deactivated = await request(
      'POST',
      IDENTITY_PATHS.userDeactivate.replace(':userId', cashier.user.id),
      { cookie: owner },
    );
    expect(deactivated.status).toBe(200);
    expect((deactivated.body as UserResponse).user.isActive).toBe(false);

    const session = await request('GET', IDENTITY_PATHS.session, { cookie: cashierCookie });
    expect(session.status).toBe(401);

    const sessions = await target?.query<{ revoked: boolean }>(
      'select bool_and(revoked_at is not null) as revoked from identity_session where user_id = $1',
      [cashier.user.id],
    );
    expect(sessions?.rows[0]?.revoked).toBe(true);
  });

  it('revokes the sessions on a role change and audits old and new role', async () => {
    const owner = await setup();
    const cashier = await createCashier(owner);
    const cashierCookie = cookieOf(await loginAs('carla', CASHIER_PASSWORD));

    const changed = await request('PATCH', IDENTITY_PATHS.user.replace(':userId', cashier.user.id), {
      cookie: owner,
      body: { fullName: 'Carla Actualizada', role: 'warehouse' },
    });
    expect(changed.status).toBe(200);
    expect((changed.body as UserResponse).user.role).toBe('warehouse');

    const session = await request('GET', IDENTITY_PATHS.session, { cookie: cashierCookie });
    expect(session.status).toBe(401);

    const audit = await target?.query<{ event: string; old_role: string | null; new_role: string | null }>(
      `select event, old_role, new_role from identity_audit_log
        where event in ('user_name_changed', 'user_role_changed') order by occurred_at`,
    );
    expect(audit?.rows).toEqual([
      { event: 'user_name_changed', old_role: null, new_role: null },
      { event: 'user_role_changed', old_role: 'cashier', new_role: 'warehouse' },
    ]);
  });

  it('keeps repeating a deactivation or a reactivation from writing a second audit row (S21)', async () => {
    const owner = await setup();
    const cashier = await createCashier(owner);
    const path = IDENTITY_PATHS.userDeactivate.replace(':userId', cashier.user.id);

    await request('POST', path, { cookie: owner });
    await request('POST', path, { cookie: owner });

    const audit = await target?.query<{ total: number }>(
      `select count(*)::int as total from identity_audit_log where event = 'user_deactivated'`,
    );
    expect(audit?.rows[0]?.total).toBe(1);

    const reactivate = IDENTITY_PATHS.userReactivate.replace(':userId', cashier.user.id);
    await request('POST', reactivate, { cookie: owner });
    await request('POST', reactivate, { cookie: owner });
    const reactivated = await target?.query<{ total: number }>(
      `select count(*)::int as total from identity_audit_log where event = 'user_reactivated'`,
    );
    expect(reactivated?.rows[0]?.total).toBe(1);
  });

  it('resets a password, revokes the sessions and refuses the own password through the manager action (S21)', async () => {
    const owner = await setup();
    const cashier = await createCashier(owner);
    const cashierCookie = cookieOf(await loginAs('carla', CASHIER_PASSWORD));

    const reset = await request(
      'POST',
      IDENTITY_PATHS.userPassword.replace(':userId', cashier.user.id),
      { cookie: owner, body: { password: 'clave nueva 456' } },
    );
    expect(reset.status).toBe(200);
    expect(reset.body).toEqual({ passwordChanged: true });

    expect((await loginAs('carla', CASHIER_PASSWORD)).status).toBe(401);
    expect((await loginAs('carla', 'clave nueva 456')).status).toBe(200);
    expect((await request('GET', IDENTITY_PATHS.session, { cookie: cashierCookie })).status).toBe(401);

    const ownerSession = await request('GET', IDENTITY_PATHS.session, { cookie: owner });
    const own = await request(
      'POST',
      IDENTITY_PATHS.userPassword.replace(
        ':userId',
        (ownerSession.body as SessionResponse).user.id,
      ),
      { cookie: owner, body: { password: 'otra clave 789' } },
    );
    expect(own.status).toBe(403);
    expect(errorOf(own).message).toBe(IDENTITY_ERROR_MESSAGES.ownPasswordViaManager);
  });
});

describe('own password (S13, S14, S22)', () => {
  it('changes the password, keeps this session and revokes the other, and audits the change', async () => {
    const owner = await setup();
    const other = cookieOf(await loginAs('ana', OWNER_BODY.password));

    const changed = await request('POST', IDENTITY_PATHS.ownPassword, {
      cookie: owner,
      body: { currentPassword: OWNER_BODY.password, newPassword: 'frase nueva 456' },
    });
    expect(changed.status).toBe(200);
    expect(changed.body).toEqual({ passwordChanged: true });

    expect((await request('GET', IDENTITY_PATHS.session, { cookie: owner })).status).toBe(200);
    expect((await request('GET', IDENTITY_PATHS.session, { cookie: other })).status).toBe(401);
    expect((await loginAs('ana', OWNER_BODY.password)).status).toBe(401);
    expect((await loginAs('ana', 'frase nueva 456')).status).toBe(200);

    const audit = await target?.query<{ event: string; target_user_id: string | null }>(
      `select event, target_user_id from identity_audit_log where event = 'own_password_changed'`,
    );
    expect(audit?.rows).toHaveLength(1);
    expect(audit?.rows[0]?.target_user_id).toBeTypeOf('string');
  });

  it('answers a wrong current password with 400 next to the field, changes nothing and audits it (S14, S22)', async () => {
    const owner = await setup();

    const wrong = await request('POST', IDENTITY_PATHS.ownPassword, {
      cookie: owner,
      body: { currentPassword: 'otra clave', newPassword: 'frase nueva 456' },
    });

    expect(wrong.status).toBe(400);
    expect(errorOf(wrong)).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: IDENTITY_ERROR_MESSAGES.currentPasswordWrong,
      details: [IDENTITY_ERROR_MESSAGES.currentPasswordWrong],
    });
    expect(errorOf(wrong).fieldErrors).toEqual([
      { field: 'currentPassword', message: IDENTITY_ERROR_MESSAGES.currentPasswordWrong },
    ]);
    expect((await loginAs('ana', OWNER_BODY.password)).status).toBe(200);
    expect((await loginAs('ana', 'frase nueva 456')).status).toBe(401);

    const audit = await target?.query<{ total: number }>(
      `select count(*)::int as total from identity_audit_log where event = 'password_change_failed'`,
    );
    expect(audit?.rows[0]?.total).toBe(1);
  });

  it('throttles wrong current passwords in the same window as failed logins (S22)', async () => {
    const owner = await setup();
    const wrong = () =>
      request('POST', IDENTITY_PATHS.ownPassword, {
        cookie: owner,
        body: { currentPassword: 'otra clave', newPassword: 'frase nueva 456' },
      });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await wrong()).status).toBe(400);
    }
    const throttled = await wrong();
    expect(throttled.status).toBe(429);
    expect(errorOf(throttled).code).toBe('TOO_MANY_REQUESTS');

    const right = await request('POST', IDENTITY_PATHS.ownPassword, {
      cookie: owner,
      body: { currentPassword: OWNER_BODY.password, newPassword: 'frase nueva 456' },
    });
    expect(right.status).toBe(429);

    // S24: the two refusals are their own event, one row each, with the username,
    // the address and the business, and they never extend the limit.
    const rows = await target?.query<{ event: string; total: number }>(
      `select event, count(*)::int as total from identity_audit_log
        where event in ('password_change_failed', 'attempt_throttled')
        group by event`,
    );
    const byEvent = Object.fromEntries((rows?.rows ?? []).map((row) => [row.event, row.total]));
    expect(byEvent['password_change_failed']).toBe(3);
    expect(byEvent['attempt_throttled']).toBe(2);

    const refused = await target?.query<{
      business_id: string | null;
      target_user_id: string | null;
      username: string | null;
      address: string | null;
    }>(
      `select business_id, target_user_id, username, address from identity_audit_log
        where event = 'attempt_throttled'`,
    );
    for (const row of refused?.rows ?? []) {
      expect(row.business_id).not.toBeNull();
      expect(row.target_user_id).not.toBeNull();
      expect(row.username).toBe(OWNER_BODY.username);
      expect(row.address).not.toBeNull();
    }
  });

  it('never writes a password or a hash into the audit trail or a response (S6, S15)', async () => {
    const owner = await setup();
    const cashier = await createCashier(owner, 'carla');

    await request('POST', IDENTITY_PATHS.userPassword.replace(':userId', cashier.user.id), {
      cookie: owner,
      body: { password: 'clave auditada 789' },
    });
    await request('POST', IDENTITY_PATHS.ownPassword, {
      cookie: owner,
      body: { currentPassword: OWNER_BODY.password, newPassword: 'clave propia 789' },
    });

    const audit = await target?.query<{ row: string }>(
      'select row_to_json(identity_audit_log)::text as row from identity_audit_log',
    );
    const text = (audit?.rows ?? []).map((row) => row.row).join('\n');
    for (const secret of ['clave auditada 789', 'clave propia 789', 'argon2id', CASHIER_PASSWORD]) {
      expect(text).not.toContain(secret);
    }
  });
});
