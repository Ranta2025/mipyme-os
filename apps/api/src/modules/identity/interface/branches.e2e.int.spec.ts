import {
  IDENTITY_ERROR_MESSAGES,
  IDENTITY_PATHS,
  identityBranchPath,
  type ApiErrorEnvelope,
  type BranchListResponse,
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
 * Branches over real HTTP on a real PostgreSQL, with the limited application
 * role of the integration harness (S36, S37, S38, S43).
 *
 * The indexes and checks the use case relies on are the server's: the unique
 * name per business ignoring case, the single main branch, the main branch that
 * cannot be deactivated, and the audit table that only accepts inserts.
 */
const COOKIE_NAME = 'mipyme_session';
const OWNER_BODY = {
  businessName: 'Bodega La Esquina',
  ownerFullName: 'Ana Pérez',
  username: 'ana',
  password: 'frase segura 123',
};
const CASHIER_PASSWORD = 'clave cajera 123';
const ADMIN_PASSWORD = 'clave admin 123';

let app: TestApp | undefined;
let target: IntegrationDatabase | undefined;

beforeEach(async () => {
  target = await startIntegrationDatabase();
  await target.migrate();
  app = await bootTestApp(
    testConfig({ databaseUrl: target.databaseUrl, loginMaxFailures: 5, logLevel: 'error' }),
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

async function setup(): Promise<string> {
  const response = await request('POST', IDENTITY_PATHS.setup, { body: OWNER_BODY });
  expect(response.status).toBe(201);
  return cookieOf(response);
}

async function loginAs(username: string, password: string): Promise<HttpResponse> {
  return await request('POST', IDENTITY_PATHS.login, { body: { username, password } });
}

async function createUser(
  owner: string,
  body: { fullName: string; username: string; role: 'admin' | 'cashier'; password: string },
): Promise<UserResponse> {
  const response = await request('POST', IDENTITY_PATHS.users, { cookie: owner, body });
  expect(response.status).toBe(201);
  return response.body as UserResponse;
}

function errorOf(response: HttpResponse): ApiErrorEnvelope['error'] {
  return (response.body as ApiErrorEnvelope).error;
}

async function listBranches(cookie: string): Promise<BranchListResponse> {
  const response = await request('GET', IDENTITY_PATHS.branches, { cookie });
  expect(response.status).toBe(200);
  return response.body as BranchListResponse;
}

async function mainBranchId(cookie: string): Promise<string> {
  const list = await listBranches(cookie);
  const main = list.branches.find((branch) => branch.isMain);
  if (main === undefined) {
    throw new Error('la lista no trae la sucursal principal');
  }
  return main.id;
}

async function branchRows(): Promise<readonly { name: string; is_main: boolean; is_active: boolean }[]> {
  const rows = await target?.query<{ name: string; is_main: boolean; is_active: boolean }>(
    'select name, is_main, is_active from branch order by name',
  );
  return rows?.rows ?? [];
}

async function branchEvents(): Promise<
  readonly { event: string; target_branch_id: string | null; actor_user_id: string | null }[]
> {
  const rows = await target?.query<{
    event: string;
    target_branch_id: string | null;
    actor_user_id: string | null;
  }>(
    `select event, target_branch_id, actor_user_id
       from identity_audit_log
      where event like 'branch\\_%'
      order by occurred_at, event`,
  );
  return rows?.rows ?? [];
}

describe('setup creates the main branch (S36)', () => {
  it('creates Principal as the only main branch, listed by the owner, covered by the setup record', async () => {
    const owner = await setup();

    expect(await branchRows()).toEqual([
      { name: 'Principal', is_main: true, is_active: true },
    ]);
    await expect(listBranches(owner)).resolves.toMatchObject({
      branches: [
        {
          name: 'Principal',
          address: null,
          phone: null,
          isMain: true,
          isActive: true,
        },
      ],
    });

    // The setup record covers the branch: no branch event of its own (S38).
    const events = await target?.query<{ event: string }>(
      'select event from identity_audit_log order by occurred_at',
    );
    expect(events?.rows.map((row) => row.event)).toEqual(['setup']);
    expect(await branchEvents()).toEqual([]);
  });
});

describe('branches over HTTP (S37)', () => {
  it('answers 401 without a session and 403 for roles without the capability, changing nothing', async () => {
    const owner = await setup();
    const branchId = await mainBranchId(owner);
    const cashier = await createUser(owner, {
      fullName: 'Carla Caja',
      username: 'carla',
      role: 'cashier',
      password: CASHIER_PASSWORD,
    });
    expect(cashier.user.role).toBe('cashier');
    const cashierCookie = cookieOf(await loginAs('carla', CASHIER_PASSWORD));

    expect((await request('GET', IDENTITY_PATHS.branches)).status).toBe(401);
    expect((await request('GET', IDENTITY_PATHS.branches, { cookie: cashierCookie })).status).toBe(
      403,
    );
    expect(
      (
        await request('POST', IDENTITY_PATHS.branches, {
          cookie: cashierCookie,
          body: { name: 'Otra', address: null, phone: null },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request('PATCH', identityBranchPath(branchId), {
          cookie: cashierCookie,
          body: { name: 'Otra', address: null, phone: null },
        })
      ).status,
    ).toBe(403);
    expect(
      (await request('POST', identityBranchPath(branchId, 'deactivate'), { cookie: cashierCookie }))
        .status,
    ).toBe(403);
    expect(
      (await request('POST', identityBranchPath(branchId, 'reactivate'), { cookie: cashierCookie }))
        .status,
    ).toBe(403);

    expect(await branchRows()).toEqual([
      { name: 'Principal', is_main: true, is_active: true },
    ]);
    expect(await branchEvents()).toEqual([]);

    const forbidden = await request('GET', IDENTITY_PATHS.branches, { cookie: cashierCookie });
    expect(errorOf(forbidden)).toMatchObject({
      code: 'FORBIDDEN',
      message: IDENTITY_ERROR_MESSAGES.forbidden,
    });
  });

  it('creates, edits, deactivates and reactivates a branch under the session business, audited (S37, S38)', async () => {
    const owner = await setup();
    const created = await request('POST', IDENTITY_PATHS.branches, {
      cookie: owner,
      body: { name: '  Centro  ', address: ' Av. Siempre Viva 742 ', phone: '+54 11 5555-1234' },
    });
    expect(created.status).toBe(201);
    const branch = (created.body as BranchResponse).branch;
    expect(branch).toMatchObject({
      name: 'Centro',
      address: 'Av. Siempre Viva 742',
      phone: '+54 11 5555-1234',
      isActive: true,
      isMain: false,
    });

    // Duplicate name ignoring case: 409 next to the name field (S35).
    const duplicate = await request('POST', IDENTITY_PATHS.branches, {
      cookie: owner,
      body: { name: ' CENTRO ', address: null, phone: null },
    });
    expect(duplicate.status).toBe(409);
    expect(errorOf(duplicate)).toMatchObject({
      code: 'CONFLICT',
      message: IDENTITY_ERROR_MESSAGES.branchNameTaken,
    });
    expect(errorOf(duplicate).fieldErrors).toEqual([
      { field: 'name', message: IDENTITY_ERROR_MESSAGES.branchNameTaken },
    ]);

    // Editing the main branch is allowed; deactivating it is not (checked below).
    const edited = await request('PATCH', identityBranchPath(branch.id), {
      cookie: owner,
      body: { name: 'Centro Nuevo', address: '', phone: '' },
    });
    expect(edited.status).toBe(200);
    expect((edited.body as BranchResponse).branch).toMatchObject({
      name: 'Centro Nuevo',
      address: null,
      phone: null,
    });

    const editedAgain = await request('PATCH', identityBranchPath(branch.id), {
      cookie: owner,
      body: { name: 'Centro Nuevo', address: null, phone: null },
    });
    expect(editedAgain.status).toBe(200);

    const off = await request('POST', identityBranchPath(branch.id, 'deactivate'), {
      cookie: owner,
    });
    expect(off.status).toBe(200);
    expect((off.body as BranchResponse).branch.isActive).toBe(false);

    // A deactivated branch stays in the list (S35).
    const afterDeactivation = await listBranches(owner);
    expect(afterDeactivation.branches.map((entry) => [entry.name, entry.isActive])).toEqual([
      ['Principal', true],
      ['Centro Nuevo', false],
    ]);

    const on = await request('POST', identityBranchPath(branch.id, 'reactivate'), {
      cookie: owner,
    });
    expect(on.status).toBe(200);
    expect((on.body as BranchResponse).branch.isActive).toBe(true);

    // Repeating a state action changes nothing and writes no second row (S35).
    expect(
      (await request('POST', identityBranchPath(branch.id, 'reactivate'), { cookie: owner }))
        .status,
    ).toBe(200);

    const events = await branchEvents();
    expect(events.map((row) => row.event)).toEqual([
      'branch_created',
      'branch_updated',
      'branch_deactivated',
      'branch_reactivated',
    ]);
    expect(new Set(events.map((row) => row.target_branch_id))).toEqual(new Set([branch.id]));
    for (const row of events) {
      expect(row.actor_user_id).not.toBeNull();
    }

    const audit = await target?.query<{ event: string }>(
      `select event from identity_audit_log where event like 'branch\\_%' order by occurred_at`,
    );
    expect(audit?.rows.map((row) => row.event)).toEqual([
      'branch_created',
      'branch_updated',
      'branch_deactivated',
      'branch_reactivated',
    ]);

    // The response never carries a credential (S6).
    expect(JSON.stringify(afterDeactivation)).not.toContain('argon2id');
    expect(JSON.stringify(afterDeactivation)).not.toContain(OWNER_BODY.password);
  });

  it('never deactivates the main branch but lets it be renamed (S35)', async () => {
    const owner = await setup();
    const branchId = await mainBranchId(owner);

    const refused = await request('POST', identityBranchPath(branchId, 'deactivate'), {
      cookie: owner,
    });
    expect(refused.status).toBe(409);
    expect(errorOf(refused)).toMatchObject({
      code: 'CONFLICT',
      message: IDENTITY_ERROR_MESSAGES.mainBranchCannotBeDeactivated,
    });

    const renamed = await request('PATCH', identityBranchPath(branchId), {
      cookie: owner,
      body: { name: 'Casa Central', address: 'Calle 1', phone: null },
    });
    expect(renamed.status).toBe(200);
    expect((renamed.body as BranchResponse).branch).toMatchObject({
      name: 'Casa Central',
      isMain: true,
      isActive: true,
    });

    expect(await branchRows()).toEqual([
      { name: 'Casa Central', is_main: true, is_active: true },
    ]);
    expect((await branchEvents()).map((row) => row.event)).toEqual(['branch_updated']);
  });

  it('has exactly one winner between two parallel creations of the same name (S35)', async () => {
    const owner = await setup();

    const responses = await Promise.all([
      request('POST', IDENTITY_PATHS.branches, {
        cookie: owner,
        body: { name: 'Norte', address: null, phone: null },
      }),
      request('POST', IDENTITY_PATHS.branches, {
        cookie: owner,
        body: { name: 'NORTE', address: null, phone: null },
      }),
    ]);

    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    const rows = await target?.query<{ total: number }>(
      `select count(*)::int as total from branch where lower(name) = 'norte'`,
    );
    expect(rows?.rows[0]?.total).toBe(1);
  });

  it('answers 404 for a malformed or unknown branch id, never a 500 (S37)', async () => {
    const owner = await setup();
    const missing = '6f2f0f74-4c1c-4a63-9c1d-2a4b8f0d7e11';

    for (const path of [
      identityBranchPath('not-a-uuid'),
      identityBranchPath(missing),
      identityBranchPath('not-a-uuid', 'deactivate'),
      identityBranchPath(missing, 'reactivate'),
    ]) {
      const method = path.includes('/deactivate') || path.includes('/reactivate') ? 'POST' : 'PATCH';
      const response = await request(method, path, {
        cookie: owner,
        body: { name: 'Otra', address: null, phone: null },
      });
      expect(response.status, path).toBe(404);
      expect(errorOf(response).message).toBe(IDENTITY_ERROR_MESSAGES.branchNotFound);
    }

    // The main branch is still the only one and nothing was audited.
    expect(await branchRows()).toEqual([
      { name: 'Principal', is_main: true, is_active: true },
    ]);
    expect(await branchEvents()).toEqual([]);
  });

  it('lets an admin manage branches, because both capabilities are theirs (S37)', async () => {
    const owner = await setup();
    const admin = await createUser(owner, {
      fullName: 'Bea Admin',
      username: 'bea',
      role: 'admin',
      password: ADMIN_PASSWORD,
    });
    expect(admin.user.role).toBe('admin');
    const adminCookie = cookieOf(await loginAs('bea', ADMIN_PASSWORD));

    expect((await listBranches(adminCookie)).branches).toHaveLength(1);
    const created = await request('POST', IDENTITY_PATHS.branches, {
      cookie: adminCookie,
      body: { name: 'Sur', address: null, phone: null },
    });
    expect(created.status).toBe(201);
    expect((await branchEvents()).map((row) => row.event)).toEqual(['branch_created']);
  });
});
