import {
  IDENTITY_PATHS,
  identityBranchPath,
  identityUserPath,
  type ApiErrorEnvelope,
  type AuditListResponse,
  type BranchResponse,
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
 * The audit trail over real HTTP (S40, S41) with the limited application role
 * (S43).
 *
 * The trail is written by the use cases of this module and read here: the page is
 * a keyset newest first, with optional date range, event types and user filters,
 * and the read resolves the names without ever carrying a credential. The
 * `attempt_throttled` rows of a burst stay hidden unless the request asks for
 * them, and a failed login of a username that does not exist belongs to no
 * business and is never listed.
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

let app: TestApp | undefined;
let target: IntegrationDatabase | undefined;

beforeEach(async () => {
  target = await startIntegrationDatabase();
  await target.migrate();
  app = await bootTestApp(
    testConfig({ databaseUrl: target.databaseUrl, loginMaxFailures: 2, logLevel: 'error' }),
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

async function createAdmin(owner: string, username = 'bea'): Promise<UserResponse> {
  const response = await request('POST', IDENTITY_PATHS.users, {
    cookie: owner,
    body: { fullName: 'Bea Admin', username, role: 'admin', password: ADMIN_PASSWORD },
  });
  expect(response.status).toBe(201);
  return response.body as UserResponse;
}

async function createCashier(owner: string, username = 'carla'): Promise<UserResponse> {
  const response = await request('POST', IDENTITY_PATHS.users, {
    cookie: owner,
    body: { fullName: 'Carla Caja', username, role: 'cashier', password: CASHIER_PASSWORD },
  });
  expect(response.status).toBe(201);
  return response.body as UserResponse;
}

async function audit(cookie: string | undefined, query = ''): Promise<HttpResponse> {
  return await request('GET', `${IDENTITY_PATHS.audit}${query}`, {
    ...(cookie === undefined ? {} : { cookie }),
  });
}

async function list(cookie: string | undefined, query = ''): Promise<AuditListResponse> {
  const response = await audit(cookie, query);
  expect(response.status).toBe(200);
  return response.body as AuditListResponse;
}

async function auditCount(): Promise<number> {
  const rows = await target?.query<{ total: number }>(
    'select count(*)::int as total from identity_audit_log',
  );
  return rows?.rows[0]?.total ?? 0;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

describe('audit access (S41)', () => {
  it('answers 401 without a session and 403 for every role but the owner, and reading is not recorded', async () => {
    const owner = await setup();
    const admin = await createAdmin(owner);
    expect(admin.user.role).toBe('admin');
    const adminCookie = cookieOf(await loginAs('bea', ADMIN_PASSWORD));
    const cashier = await createCashier(owner);
    expect(cashier.user.role).toBe('cashier');
    const cashierCookie = cookieOf(await loginAs('carla', CASHIER_PASSWORD));

    const anonymous = await audit(undefined);
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get('cache-control')).toBe('no-store');

    for (const cookie of [adminCookie, cashierCookie]) {
      const forbidden = await audit(cookie);
      expect(forbidden.status).toBe(403);
      expect(errorOf(forbidden).code).toBe('FORBIDDEN');
    }

    const before = await auditCount();
    const page = await audit(owner);
    expect(page.status).toBe(200);
    // The trail is sensitive: the same `no-store` the session read carries (S25).
    expect(page.headers.get('cache-control')).toBe('no-store');
    // Reading the trail is not itself recorded (S40).
    expect(await auditCount()).toBe(before);
  });
});

describe('audit content (S38, S40)', () => {
  it('lists newest first with resolved users and branch, role changes and no credential', async () => {
    const owner = await setup();
    const createdBranch = await request('POST', IDENTITY_PATHS.branches, {
      cookie: owner,
      body: { name: 'Centro', address: null, phone: null },
    });
    expect(createdBranch.status).toBe(201);
    const branchId = (createdBranch.body as BranchResponse).branch.id;
    await sleep(5);
    await request('PATCH', identityBranchPath(branchId), {
      cookie: owner,
      body: { name: 'Centro Nuevo', address: 'Av. 1', phone: null },
    });
    await sleep(5);
    await request('POST', identityBranchPath(branchId, 'deactivate'), { cookie: owner });
    await sleep(5);
    await request('POST', identityBranchPath(branchId, 'reactivate'), { cookie: owner });
    await sleep(5);
    const cashier = await createCashier(owner);
    await sleep(5);
    await request('PATCH', identityUserPath(cashier.user.id), {
      cookie: owner,
      body: { fullName: 'Carla Caja', role: 'warehouse' },
    });

    const page = await list(owner);

    // The API answers exactly the order of the source of truth: newest first.
    const stored = await target?.query<{ event: string }>(
      `select event from identity_audit_log
        where business_id is not null
        order by occurred_at desc, id desc`,
    );
    expect(page.entries.map((entry) => entry.event)).toEqual(stored?.rows.map((row) => row.event));
    expect(new Set(page.entries.map((entry) => entry.event))).toEqual(
      new Set([
        'setup',
        'branch_created',
        'branch_updated',
        'branch_deactivated',
        'branch_reactivated',
        'user_created',
        'user_role_changed',
      ]),
    );

    const created = await list(owner, '?events=branch_created');
    expect(created.entries).toHaveLength(1);
    expect(created.entries[0]).toMatchObject({
      event: 'branch_created',
      actor: { name: 'Ana Pérez', username: 'ana' },
      targetUser: null,
      branch: { id: branchId, name: 'Centro Nuevo' },
      oldRole: null,
      newRole: null,
      attemptedUsername: null,
      address: null,
    });
    expect(Number.isNaN(Date.parse(created.entries[0]?.occurredAt ?? ''))).toBe(false);

    const roleChange = await list(owner, '?events=user_role_changed');
    expect(roleChange.entries).toHaveLength(1);
    expect(roleChange.entries[0]).toMatchObject({
      targetUser: { name: 'Carla Caja', username: 'carla' },
      oldRole: 'cashier',
      newRole: 'warehouse',
      actor: { name: 'Ana Pérez', username: 'ana' },
      branch: null,
    });

    // No credential can travel in this shape (S6).
    const raw = JSON.stringify(page);
    expect(raw).not.toContain(OWNER.password);
    expect(raw).not.toContain(CASHIER_PASSWORD);
    expect(raw).not.toContain('argon2id');
    expect(raw).not.toContain('token');
  });

  it('shows the failed attempts of a known user but not those of an unknown one, and hides attempt_throttled unless asked (S40, S41)', async () => {
    const owner = await setup();
    await createCashier(owner);

    expect((await loginAs('carla', CASHIER_PASSWORD)).status).toBe(200);
    expect((await loginAs('fantasma', 'clave equivocada')).status).toBe(401);
    expect((await loginAs('carla', 'clave equivocada 1')).status).toBe(401);
    expect((await loginAs('carla', 'clave equivocada 2')).status).toBe(429);

    const hidden = await target?.query<{ total: number; without_business: number }>(
      `select count(*) filter (where event = 'attempt_throttled')::int as total,
              count(*) filter (where business_id is null)::int as without_business
         from identity_audit_log`,
    );
    expect(hidden?.rows[0]?.total).toBe(1);
    expect(hidden?.rows[0]?.without_business).toBe(1);

    const page = await list(owner);
    expect(page.entries.map((entry) => entry.event)).not.toContain('attempt_throttled');
    // The business-less failed login is in no business and is not listed (S40).
    expect(page.entries.some((entry) => entry.attemptedUsername === 'fantasma')).toBe(false);

    const failed = await list(owner, '?events=login_failed');
    expect(failed.entries).toHaveLength(1);
    expect(failed.entries[0]).toMatchObject({
      event: 'login_failed',
      attemptedUsername: 'carla',
      actor: null,
    });
    expect(failed.entries[0]?.address).toBe('127.0.0.1');

    // Asking for the event type is what shows the throttled burst (S41).
    const throttled = await list(owner, '?events=attempt_throttled');
    expect(throttled.entries).toHaveLength(1);
    expect(throttled.entries[0]).toMatchObject({
      event: 'attempt_throttled',
      attemptedUsername: 'carla',
      address: '127.0.0.1',
    });

    const raw = JSON.stringify(throttled);
    expect(raw).not.toContain('clave equivocada');
    expect(raw).not.toContain('frase segura 123');
  });

  it('filters by date range, event types and a user as actor or target (S40)', async () => {
    const owner = await setup();
    const admin = await createAdmin(owner);
    const adminCookie = cookieOf(await loginAs('bea', ADMIN_PASSWORD));
    await request('POST', IDENTITY_PATHS.users, {
      cookie: adminCookie,
      body: {
        fullName: 'Carla Caja',
        username: 'carla',
        role: 'cashier',
        password: CASHIER_PASSWORD,
      },
    });
    const cashier = await target?.query<{ id: string }>(
      `select id from identity_user where username = 'carla'`,
    );
    const cashierId = cashier?.rows[0]?.id as string;
    await request('PATCH', identityUserPath(cashierId), {
      cookie: owner,
      body: { fullName: 'Carla Caja', role: 'warehouse' },
    });

    // A user filter matches the actor or the target of a row.
    const byAdmin = await list(owner, `?userId=${admin.user.id}`);
    expect(byAdmin.entries).toHaveLength(3);
    expect(byAdmin.entries.map((entry) => entry.event).sort()).toEqual([
      'login_succeeded',
      'user_created',
      'user_created',
    ]);
    for (const entry of byAdmin.entries) {
      const usernames = [entry.actor?.username, entry.targetUser?.username];
      expect(usernames).toContain('bea');
    }
    expect(byAdmin.entries.some((entry) => entry.event === 'user_role_changed')).toBe(false);
    expect(byAdmin.entries.some((entry) => entry.event === 'setup')).toBe(false);

    const byTarget = await list(owner, `?userId=${cashierId}`);
    expect(byTarget.entries.map((entry) => entry.event).sort()).toEqual([
      'user_created',
      'user_role_changed',
    ]);

    const eventTypes = await list(owner, '?events=user_created');
    expect(eventTypes.entries).toHaveLength(2);
    expect(eventTypes.entries.every((entry) => entry.event === 'user_created')).toBe(true);

    const future = await list(owner, `?from=${new Date(Date.now() + 60_000).toISOString()}`);
    expect(future).toEqual({ entries: [], nextCursor: null });
    const past = await list(owner, `?to=${new Date(Date.now() - 60_000).toISOString()}`);
    expect(past).toEqual({ entries: [], nextCursor: null });
    const range = await list(
      owner,
      `?from=${new Date(Date.now() - 60_000).toISOString()}&to=${new Date(
        Date.now() + 60_000,
      ).toISOString()}`,
    );
    expect(range.entries.length).toBeGreaterThanOrEqual(5);
  });

  it('answers 400 for an unreadable filter instead of an empty or wrong page', async () => {
    const owner = await setup();

    for (const query of [
      '?events=not_an_event',
      '?cursor=not-a-cursor',
      '?userId=not-a-uuid',
      '?from=not-a-date',
    ]) {
      const response = await audit(owner, query);
      expect(response.status, query).toBe(400);
      expect(errorOf(response).code).toBe('VALIDATION_ERROR');
    }
  });
});

describe('audit pagination (S40)', () => {
  it('pages 50 by default, follows the opaque cursor and never returns more than 200', async () => {
    const owner = await setup();
    const business = await target?.query<{ id: string }>('select id from business');
    const businessId = business?.rows[0]?.id as string;
    const user = await target?.query<{ id: string }>(
      `select id from identity_user where role = 'owner'`,
    );
    const ownerId = user?.rows[0]?.id as string;

    await target?.query(
      `insert into identity_audit_log (business_id, event, actor_user_id, occurred_at)
       select $1, 'user_created', $2, timestamptz '2026-01-01T00:00:00Z' - (n || ' seconds')::interval
         from generate_series(1, 220) as n`,
      [businessId, ownerId],
    );

    const first = await list(owner, '?events=user_created');
    expect(first.entries).toHaveLength(50);
    expect(first.nextCursor).not.toBeNull();

    const seen: string[] = [];
    let cursor: string | null = first.nextCursor;
    let page = first;
    for (let round = 0; round < 10 && page.nextCursor !== null; round += 1) {
      seen.push(...page.entries.map((entry) => entry.occurredAt));
      page = await list(
        owner,
        `?events=user_created&cursor=${encodeURIComponent(String(cursor))}`,
      );
      cursor = page.nextCursor;
    }
    seen.push(...page.entries.map((entry) => entry.occurredAt));

    // 220 seeded rows, each page of 50, the last one of 20, no repeats.
    expect(seen).toHaveLength(220);
    expect(new Set(seen).size).toBe(220);
    const instants = seen.map((occurredAt) => Date.parse(occurredAt));
    expect(instants).toEqual([...instants].sort((left, right) => right - left));

    // `limit` is capped by the contract: asking for 500 returns 200 (S40).
    const capped = await list(owner, '?events=user_created&limit=500');
    expect(capped.entries).toHaveLength(200);
    expect(capped.nextCursor).not.toBeNull();
  });
});
