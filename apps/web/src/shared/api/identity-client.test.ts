import {
  IDENTITY_ERROR_CODES,
  IDENTITY_ERROR_MESSAGES,
  IDENTITY_PATHS,
  type ApiErrorEnvelope,
} from '@mipyme-os/contracts';
import { describe, expect, it, vi } from 'vitest';
import { TEST_SESSION } from '../../test/identity-fixtures';
import { createIdentityClient, identityUrl, isSessionResponse } from './identity-client';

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
}): ApiErrorEnvelope {
  return {
    error: {
      code: input.code,
      message: input.message,
      requestId: 'request-1',
      ...(input.details !== undefined ? { details: input.details } : {}),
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
    const fetchImpl = vi.fn<typeof fetch>(() => Promise.resolve(jsonResponse({}, 503)));

    const result = await createIdentityClient({ fetchImpl }).session();

    expect(result).toEqual({
      ok: false,
      failure: { kind: 'http', status: 503, code: 'HTTP_503', message: '', details: [] },
    });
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

  it('accepts only bodies shaped like SessionResponse', () => {
    expect(isSessionResponse(TEST_SESSION)).toBe(true);
    expect(isSessionResponse({ status: 'ok' })).toBe(false);
    expect(isSessionResponse({ user: { id: 'user-1' }, business: { id: 'b' } })).toBe(false);
    expect(isSessionResponse(null)).toBe(false);
  });
});
