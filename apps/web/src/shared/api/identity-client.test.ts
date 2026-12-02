import {
  BACKUP_STATUS_API_PATH,
  IDENTITY_ERROR_CODES,
  IDENTITY_ERROR_MESSAGES,
  IDENTITY_PATHS,
  IDENTITY_VALIDATION_MESSAGES,
  identityBranchPath,
  identityUserPath,
  type ApiErrorEnvelope,
  type BackupStatusResponse,
  type BranchSummary,
  type FieldError,
} from '@mipyme-os/contracts';
import { describe, expect, it, vi } from 'vitest';
import { TEST_SESSION } from '../../test/identity-fixtures';
import {
  auditListPath,
  createAuditClient,
  createBackupClient,
  createBranchClient,
  createIdentityClient,
  createUserManagementClient,
  identityUrl,
  isAuditListResponse,
  isBackupStatusResponse,
  isBranchListResponse,
  isBranchResponse,
  isSessionResponse,
  isUserListResponse,
  isUserResponse,
} from './identity-client';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function errorEnvelope(input: {
  readonly code: string;
  readonly message: string;
  readonly details?: readonly string[];
  readonly fieldErrors?: readonly FieldError[];
}): ApiErrorEnvelope {
  return {
    error: {
      code: input.code,
      message: input.message,
      requestId: 'request-1',
      ...(input.details !== undefined ? { details: input.details } : {}),
      ...(input.fieldErrors !== undefined ? { fieldErrors: input.fieldErrors } : {}),
    },
  };
}

describe('identity client', () => {
  it('posts the login body to the contract path with the session cookie', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() => Promise.resolve(jsonResponse(TEST_SESSION)));

    const result = await createIdentityClient({ fetchImpl }).login({
      username: 'ana',
      password: 'secreta',
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      IDENTITY_PATHS.login,
      expect.objectContaining({
        method: 'POST',
        credentials: 'same-origin',
        body: JSON.stringify({ username: 'ana', password: 'secreta' }),
      }),
    );
    expect(result).toEqual({ ok: true, data: TEST_SESSION });
  });

  it('reads the session from the contract path without a body', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() => Promise.resolve(jsonResponse(TEST_SESSION)));

    await createIdentityClient({ fetchImpl }).session();

    expect(fetchImpl).toHaveBeenCalledWith(
      IDENTITY_PATHS.session,
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('asks the public setup status path whether the first run is pending', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(jsonResponse({ setupRequired: true })),
    );

    const result = await createIdentityClient({ fetchImpl }).setupStatus();

    expect(fetchImpl.mock.calls[0]?.[0]).toBe(IDENTITY_PATHS.setupStatus);
    expect(result).toEqual({ ok: true, data: { setupRequired: true } });
  });

  it('sends the setup body to the setup path', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() => Promise.resolve(jsonResponse(TEST_SESSION)));
    const body = {
      businessName: 'Bodega La Esquina',
      ownerFullName: 'Ana Pérez',
      username: 'ana',
      password: 'secreta',
    };

    await createIdentityClient({ fetchImpl }).setup(body);

    expect(fetchImpl).toHaveBeenCalledWith(
      IDENTITY_PATHS.setup,
      expect.objectContaining({ method: 'POST', body: JSON.stringify(body) }),
    );
  });

  it('posts the logout to the logout path', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() => Promise.resolve(jsonResponse({ loggedOut: true })));

    const result = await createIdentityClient({ fetchImpl }).logout();

    expect(fetchImpl.mock.calls[0]?.[0]).toBe(IDENTITY_PATHS.logout);
    expect(result).toEqual({ ok: true, data: { loggedOut: true } });
  });

  it('turns a 401 into a failure carrying the contract code and copy', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        jsonResponse(
          errorEnvelope({
            code: IDENTITY_ERROR_CODES.invalidCredentials,
            message: IDENTITY_ERROR_MESSAGES.invalidCredentials,
          }),
          401,
        ),
      ),
    );

    const result = await createIdentityClient({ fetchImpl }).login({
      username: 'ana',
      password: 'mala',
    });

    expect(result).toEqual({
      ok: false,
      failure: {
        kind: 'http',
        status: 401,
        code: IDENTITY_ERROR_CODES.invalidCredentials,
        message: IDENTITY_ERROR_MESSAGES.invalidCredentials,
        details: [],
      },
    });
  });

  it('keeps the envelope details of a rejected payload', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        jsonResponse(
          errorEnvelope({
            code: 'BAD_REQUEST',
            message: 'La solicitud tiene datos inválidos.',
            details: ['password: demasiado corta'],
          }),
          400,
        ),
      ),
    );

    const result = await createIdentityClient({ fetchImpl }).setup({
      businessName: 'Bodega',
      ownerFullName: 'Ana Pérez',
      username: 'ana',
      password: 'x',
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('esperaba un fallo');
    }
    expect(result.failure.kind).toBe('http');
    if (result.failure.kind !== 'http') {
      throw new Error('esperaba un fallo HTTP');
    }
    expect(result.failure.details).toEqual(['password: demasiado corta']);
  });

  it('falls back to the HTTP_<status> code when the body is not an envelope', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() => Promise.resolve(jsonResponse({}, 500)));

    const result = await createIdentityClient({ fetchImpl }).session();

    expect(result).toEqual({
      ok: false,
      failure: { kind: 'http', status: 500, code: 'HTTP_500', message: '', details: [] },
    });
  });

  it('treats a gateway status as unreachable even when the body is an envelope', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        jsonResponse(
          errorEnvelope({
            code: 'SERVICE_UNAVAILABLE',
            message: 'El servicio no está disponible.',
          }),
          503,
        ),
      ),
    );

    const result = await createIdentityClient({ fetchImpl }).session();

    expect(result).toEqual({ ok: false, failure: { kind: 'unreachable' } });
  });

  it('reports a 2xx answer that is not JSON as unexpected, not unreachable', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response('<html>Proxy</html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
      ),
    );

    const result = await createIdentityClient({ fetchImpl }).session();

    // The API answered, so the panel must not blame the connection (S26).
    expect(result).toEqual({ ok: false, failure: { kind: 'unexpected' } });
  });

  it('drops details that are not a list of strings', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        jsonResponse(
          {
            error: {
              code: 'BAD_REQUEST',
              message: 'La solicitud tiene datos inválidos.',
              details: ['campo válido', 2, null],
            },
          },
          400,
        ),
      ),
    );

    const result = await createUserManagementClient({ fetchImpl }).deactivateUser('user-3');

    expect(result.ok).toBe(false);
    if (result.ok || result.failure.kind !== 'http') {
      throw new Error('esperaba un fallo HTTP');
    }
    expect(result.failure.details).toEqual([]);
  });

  it('keeps the field errors of a rejected payload paired with their field', async () => {
    const message = IDENTITY_VALIDATION_MESSAGES.passwordMinLength;
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        jsonResponse(
          errorEnvelope({
            code: 'VALIDATION_ERROR',
            message: 'La solicitud tiene datos inválidos.',
            details: [message],
            fieldErrors: [{ field: 'password', message }],
          }),
          400,
        ),
      ),
    );

    const result = await createIdentityClient({ fetchImpl }).setup({
      businessName: 'Bodega',
      ownerFullName: 'Ana Pérez',
      username: 'ana',
      password: 'x',
    });

    expect(result.ok).toBe(false);
    if (result.ok || result.failure.kind !== 'http') {
      throw new Error('esperaba un fallo HTTP');
    }
    expect(result.failure.fieldErrors).toEqual([{ field: 'password', message }]);
  });

  it('drops field errors that are not pairs of strings', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        jsonResponse(
          errorEnvelope({
            code: 'VALIDATION_ERROR',
            message: 'La solicitud tiene datos inválidos.',
            // A foreign body never becomes a field error the screen would render.
            fieldErrors: [{ field: 1 }, null, 'password'] as unknown as readonly FieldError[],
          }),
          400,
        ),
      ),
    );

    const result = await createIdentityClient({ fetchImpl }).session();

    expect(result.ok).toBe(false);
    if (result.ok || result.failure.kind !== 'http') {
      throw new Error('esperaba un fallo HTTP');
    }
    expect(result.failure.fieldErrors).toBeUndefined();
  });

  it('reports an unreachable API instead of a rejection when the request throws', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() => Promise.reject(new TypeError('fetch failed')));

    const result = await createIdentityClient({ fetchImpl }).login({
      username: 'ana',
      password: 'secreta',
    });

    expect(result).toEqual({ ok: false, failure: { kind: 'unreachable' } });
  });

  it('prefixes an explicit base URL to the contract path', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() => Promise.resolve(jsonResponse(TEST_SESSION)));

    await createIdentityClient({ fetchImpl, baseUrl: 'http://api.local' }).session();

    expect(fetchImpl.mock.calls[0]?.[0]).toBe(`http://api.local${IDENTITY_PATHS.session}`);
    expect(identityUrl(IDENTITY_PATHS.login, 'http://api.local/')).toBe(
      `http://api.local${IDENTITY_PATHS.login}`,
    );
  });

  it('reads the user list from the contract path', async () => {
    const users = [
      { id: 'user-1', fullName: 'Ana Pérez', username: 'ana', role: 'owner', isActive: true },
    ];
    const fetchImpl = vi.fn<typeof fetch>(() => Promise.resolve(jsonResponse({ users })));

    const result = await createUserManagementClient({ fetchImpl }).listUsers();

    expect(fetchImpl).toHaveBeenCalledWith(
      IDENTITY_PATHS.users,
      expect.objectContaining({ method: 'GET', credentials: 'same-origin' }),
    );
    expect(result).toEqual({ ok: true, data: { users } });
  });

  it('sends every manager action to its contract path and body', async () => {
    const user = {
      id: 'user-3',
      fullName: 'Carla Díaz',
      username: 'carla',
      role: 'cashier',
      isActive: true,
    };
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(jsonResponse({ user, passwordChanged: true })),
    );
    const client = createUserManagementClient({ fetchImpl });

    await client.createUser({
      fullName: 'Carla Díaz',
      username: 'carla',
      role: 'cashier',
      password: 'clave-123',
    });
    await client.updateUser('user-3', { fullName: 'Carla Díaz', role: 'warehouse' });
    await client.deactivateUser('user-3');
    await client.reactivateUser('user-3');
    await client.resetUserPassword('user-3', { password: 'otra-clave' });
    await client.changeOwnPassword({ currentPassword: 'clave-123', newPassword: 'nueva-123' });

    expect(fetchImpl.mock.calls.map((call) => call[0])).toEqual([
      IDENTITY_PATHS.users,
      identityUserPath('user-3'),
      identityUserPath('user-3', 'deactivate'),
      identityUserPath('user-3', 'reactivate'),
      identityUserPath('user-3', 'password'),
      IDENTITY_PATHS.ownPassword,
    ]);
    expect(fetchImpl.mock.calls.map((call) => call[1]?.body)).toEqual([
      JSON.stringify({
        fullName: 'Carla Díaz',
        username: 'carla',
        role: 'cashier',
        password: 'clave-123',
      }),
      JSON.stringify({ fullName: 'Carla Díaz', role: 'warehouse' }),
      undefined,
      undefined,
      JSON.stringify({ password: 'otra-clave' }),
      JSON.stringify({ currentPassword: 'clave-123', newPassword: 'nueva-123' }),
    ]);
  });

  it('never turns a foreign user body into a user or a list', async () => {
    const foreign = vi.fn<typeof fetch>(() =>
      Promise.resolve(jsonResponse({ users: [{ id: 1, role: 'root' }] })),
    );

    const list = await createUserManagementClient({ fetchImpl: foreign }).listUsers();

    expect(list).toEqual({ ok: false, failure: { kind: 'unexpected' } });
    expect(isUserListResponse({ users: [] })).toBe(true);
    expect(isUserListResponse({ users: [{ id: 'user-1' }] })).toBe(false);
    expect(isUserResponse({ user: null })).toBe(false);
  });

  it('accepts only bodies shaped like SessionResponse', () => {
    expect(isSessionResponse(TEST_SESSION)).toBe(true);
    expect(isSessionResponse({ status: 'ok' })).toBe(false);
    expect(isSessionResponse({ user: { id: 'user-1' }, business: { id: 'b' } })).toBe(false);
    expect(isSessionResponse(null)).toBe(false);
  });
});

const BRANCH: BranchSummary = {
  id: 'branch-1',
  name: 'Principal',
  address: 'Calle 1 #2',
  phone: '+53 5555 1111',
  isActive: true,
  isMain: true,
};

describe('branches client (S37, S39)', () => {
  it('reads the branch list from the contract path', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(jsonResponse({ branches: [BRANCH] })),
    );

    const result = await createBranchClient({ fetchImpl }).listBranches();

    expect(fetchImpl).toHaveBeenCalledWith(
      IDENTITY_PATHS.branches,
      expect.objectContaining({ method: 'GET', credentials: 'same-origin' }),
    );
    expect(result).toEqual({ ok: true, data: { branches: [BRANCH] } });
  });

  it('sends every branch action to its contract path and body', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() => Promise.resolve(jsonResponse({ branch: BRANCH })));
    const client = createBranchClient({ fetchImpl });

    await client.createBranch({ name: 'Centro', address: null, phone: null });
    await client.updateBranch('branch-1', {
      name: 'Principal',
      address: 'Calle 1 #2',
      phone: null,
    });
    await client.deactivateBranch('branch-1');
    await client.reactivateBranch('branch-1');

    expect(fetchImpl.mock.calls.map((call) => call[0])).toEqual([
      IDENTITY_PATHS.branches,
      identityBranchPath('branch-1'),
      identityBranchPath('branch-1', 'deactivate'),
      identityBranchPath('branch-1', 'reactivate'),
    ]);
    expect(fetchImpl.mock.calls.map((call) => call[1]?.method)).toEqual([
      'POST',
      'PATCH',
      'POST',
      'POST',
    ]);
    expect(fetchImpl.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({ name: 'Centro', address: null, phone: null }),
    );
  });

  it('never turns a foreign branch body into a branch or a list', async () => {
    const foreign = vi.fn<typeof fetch>(() =>
      Promise.resolve(jsonResponse({ branches: [{ id: 1, isMain: 'yes' }] })),
    );

    const list = await createBranchClient({ fetchImpl: foreign }).listBranches();

    expect(list).toEqual({ ok: false, failure: { kind: 'unexpected' } });
    expect(isBranchListResponse({ branches: [] })).toBe(true);
    expect(isBranchListResponse({ branches: [{ id: 'branch-1' }] })).toBe(false);
    expect(isBranchResponse({ branch: BRANCH })).toBe(true);
    expect(isBranchResponse({ branch: null })).toBe(false);
  });
});

describe('backups client (S51, S52)', () => {
  const STATUS: BackupStatusResponse = {
    state: 'ok',
    lastAttemptAt: '2026-12-03T03:00:00.000Z',
    lastSuccessAt: '2026-12-03T03:00:00.000Z',
    sizeBytes: 1_048_576,
    failureCode: null,
  };

  it('reads the status from the contract path without a body', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() => Promise.resolve(jsonResponse(STATUS)));

    const result = await createBackupClient({ fetchImpl }).getBackupStatus();

    expect(fetchImpl).toHaveBeenCalledWith(
      BACKUP_STATUS_API_PATH,
      expect.objectContaining({ method: 'GET', credentials: 'same-origin' }),
    );
    expect(result).toEqual({ ok: true, data: STATUS });
  });

  it('reports a 2xx answer that is not JSON as unexpected, never unreachable (S26)', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response('el respaldo esta bien', {
          status: 200,
          headers: { 'content-type': 'text/plain' },
        }),
      ),
    );

    const result = await createBackupClient({ fetchImpl }).getBackupStatus();

    expect(result).toEqual({ ok: false, failure: { kind: 'unexpected' } });
  });

  it('never turns a foreign status body into a state', async () => {
    const foreign = vi.fn<typeof fetch>(() =>
      Promise.resolve(jsonResponse({ state: 'pending', sizeBytes: 'big' })),
    );

    const result = await createBackupClient({ fetchImpl: foreign }).getBackupStatus();

    expect(result).toEqual({ ok: false, failure: { kind: 'unexpected' } });
    expect(isBackupStatusResponse(STATUS)).toBe(true);
    expect(isBackupStatusResponse({ ...STATUS, state: 'pending' })).toBe(false);
    expect(isBackupStatusResponse({ ...STATUS, sizeBytes: 'big' })).toBe(false);
    expect(isBackupStatusResponse({ ...STATUS, failureCode: 'driver_error' })).toBe(false);
  });
});

describe('audit client (S40, S42)', () => {
  it('reads the trail from the contract path when nothing is filtered', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(jsonResponse({ entries: [], nextCursor: null })),
    );

    const result = await createAuditClient({ fetchImpl }).listAudit();

    expect(auditListPath()).toBe(IDENTITY_PATHS.audit);
    expect(fetchImpl).toHaveBeenCalledWith(
      IDENTITY_PATHS.audit,
      expect.objectContaining({ method: 'GET', credentials: 'same-origin' }),
    );
    expect(result).toEqual({ ok: true, data: { entries: [], nextCursor: null } });
  });

  it('sends the filters, the event types and the opaque cursor of S40', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(jsonResponse({ entries: [], nextCursor: null })),
    );
    const from = '2026-12-01T04:00:00.000Z';
    const to = '2026-12-06T03:59:59.999Z';

    await createAuditClient({ fetchImpl }).listAudit({
      from,
      to,
      events: ['login_failed', 'logout'],
      userId: 'user-2',
      cursor: 'cursor-1',
      limit: 100,
    });

    // The client asks by URL string; a `Request` or `URL` here would hide the
    // query this test reads, so it is refused instead of stringified.
    const target = fetchImpl.mock.calls[0]?.[0];
    if (typeof target !== 'string') {
      throw new Error('el cliente pidió la auditoría sin una URL de texto');
    }
    const url = new URL(target, 'http://panel.local');
    expect(url.pathname).toBe(IDENTITY_PATHS.audit);
    expect(url.searchParams.get('from')).toBe(from);
    expect(url.searchParams.get('to')).toBe(to);
    expect(url.searchParams.getAll('events')).toEqual(['login_failed', 'logout']);
    expect(url.searchParams.get('userId')).toBe('user-2');
    expect(url.searchParams.get('cursor')).toBe('cursor-1');
    expect(url.searchParams.get('limit')).toBe('100');
  });

  it('never turns a foreign trail body into rows', async () => {
    const foreign = vi.fn<typeof fetch>(() =>
      Promise.resolve(jsonResponse({ entries: [{ event: 'root_deleted' }], nextCursor: 3 })),
    );

    const result = await createAuditClient({ fetchImpl: foreign }).listAudit();

    expect(result).toEqual({ ok: false, failure: { kind: 'unexpected' } });
    expect(isAuditListResponse({ entries: [], nextCursor: null })).toBe(true);
    expect(isAuditListResponse({ entries: [], nextCursor: 3 })).toBe(false);
    expect(isAuditListResponse({ entries: [{ event: 'nope' }], nextCursor: null })).toBe(false);
  });
});
