import type { FieldError, SessionResponse } from '@mipyme-os/contracts';
import type { ApiResult } from '../shared/api/api-result';
import type { IdentityClient } from '../shared/api/identity-client';
import type { SessionState } from '../shared/session/session-provider';

/**
 * Identity fixtures for the route and page tests.
 *
 * They stand in for the API at the client boundary, so no test ever opens a
 * socket and every screen boots without waiting for a fake server. `fetch` is
 * only stubbed in the client's own unit test.
 */
export const TEST_SESSION: SessionResponse = {
  user: { id: 'user-1', fullName: 'Ana Pérez', username: 'ana', role: 'owner' },
  business: { id: 'business-1', name: 'Bodega La Esquina' },
};

/** Boot state of a signed-in owner: the default for the shell tests. */
export const SIGNED_IN_STATE: SessionState = { status: 'authenticated', session: TEST_SESSION };

/** Boot state of a first run: no business yet, so the setup screen wins. */
export const ANONYMOUS_SETUP_STATE: SessionState = { status: 'anonymous', setupRequired: true };

/** Boot state once a business exists: the login screen wins. */
export const ANONYMOUS_LOGIN_STATE: SessionState = { status: 'anonymous', setupRequired: false };

/** Boot state when the API does not answer at all. */
export const UNREACHABLE_STATE: SessionState = { status: 'unreachable' };

/** Boot state when the API answers a body the panel cannot use (S26). */
export const UNEXPECTED_STATE: SessionState = { status: 'unexpected' };

export function httpFailure(
  status: number,
  code: string,
  message = '',
  details: readonly string[] = [],
  fieldErrors: readonly FieldError[] = [],
): ApiResult<never> {
  return {
    ok: false,
    failure: {
      kind: 'http',
      status,
      code,
      message,
      details,
      // Omitted when empty, exactly like the client does for an envelope without it.
      ...(fieldErrors.length === 0 ? {} : { fieldErrors }),
    },
  };
}

export function unreachableFailure(): ApiResult<never> {
  return { ok: false, failure: { kind: 'unreachable' } };
}

/** An answer the panel cannot read: the request arrived, the body did not. */
export function unexpectedFailure(): ApiResult<never> {
  return { ok: false, failure: { kind: 'unexpected' } };
}

/** Identity client whose every call succeeds, with per-test overrides. */
export function createIdentityStub(overrides: Partial<IdentityClient> = {}): IdentityClient {
  return {
    session: () => Promise.resolve({ ok: true, data: TEST_SESSION }),
    setupStatus: () => Promise.resolve({ ok: true, data: { setupRequired: false } }),
    setup: () => Promise.resolve({ ok: true, data: TEST_SESSION }),
    login: () => Promise.resolve({ ok: true, data: TEST_SESSION }),
    logout: () => Promise.resolve({ ok: true, data: { loggedOut: true } }),
    ...overrides,
  };
}
