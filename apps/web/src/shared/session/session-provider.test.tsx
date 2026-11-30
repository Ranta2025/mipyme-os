import {
  IDENTITY_ERROR_CODES,
  IDENTITY_ERROR_MESSAGES,
  type SessionResponse,
} from '@mipyme-os/contracts';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { JSX } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  ANONYMOUS_LOGIN_STATE,
  ANONYMOUS_SETUP_STATE,
  SIGNED_IN_STATE,
  TEST_SESSION,
  createIdentityStub,
  httpFailure,
  unexpectedFailure,
  unreachableFailure,
} from '../../test/identity-fixtures';
import type { ApiResult } from '../api/api-result';
import type { IdentityClient } from '../api/identity-client';
import { SessionProvider, useSession, type SessionState } from './session-provider';

/** Shows every field of the context, so each rule is asserted on the rendered value. */
function SessionProbe(): JSX.Element {
  const {
    status,
    session,
    setupRequired,
    notice,
    login,
    setup,
    logout,
    expireSession,
    updateSessionUser,
  } = useSession();

  return (
    <div>
      <p>estado:{status}</p>
      <p>usuario:{session?.user.fullName ?? 'ninguno'}</p>
      <p>setup:{String(setupRequired)}</p>
      <p>aviso:{notice ?? 'ninguno'}</p>
      <button
        onClick={() => {
          void login({ username: 'ana', password: 'secreta' });
        }}
      >
        entrar
      </button>
      <button
        onClick={() => {
          void setup({
            businessName: 'Bodega La Esquina',
            ownerFullName: 'Ana Pérez',
            username: 'ana',
            password: 'secreta',
          });
        }}
      >
        configurar
      </button>
      <button
        onClick={() => {
          void logout();
        }}
      >
        salir
      </button>
      <button onClick={expireSession}>expirar</button>
      <button
        onClick={() => {
          updateSessionUser({ fullName: 'Ana Pérez Gil' });
        }}
      >
        renombrar
      </button>
    </div>
  );
}

interface RenderProviderOptions {
  readonly client?: IdentityClient;
  readonly initialState?: SessionState;
}

function renderProvider(options: RenderProviderOptions = {}): void {
  render(
    <SessionProvider
      client={options.client ?? createIdentityStub()}
      initialState={options.initialState}
    >
      <SessionProbe />
    </SessionProvider>,
  );
}

describe('SessionProvider', () => {
  it('holds the session the API returns on boot', async () => {
    renderProvider();

    expect(await screen.findByText('estado:authenticated')).toBeTruthy();
    expect(screen.getByText('usuario:Ana Pérez')).toBeTruthy();
  });

  it('treats a rejected session as anonymous and asks whether setup is pending', async () => {
    renderProvider({
      client: createIdentityStub({
        session: () =>
          Promise.resolve(
            httpFailure(401, IDENTITY_ERROR_CODES.unauthenticated, 'Necesitas iniciar sesión.'),
          ),
        setupStatus: () => Promise.resolve({ ok: true, data: { setupRequired: true } }),
      }),
    });

    expect(await screen.findByText('estado:anonymous')).toBeTruthy();
    expect(screen.getByText('setup:true')).toBeTruthy();
  });

  it('keeps the login landing when the business already exists', async () => {
    renderProvider({
      client: createIdentityStub({
        session: () => Promise.resolve(httpFailure(401, IDENTITY_ERROR_CODES.unauthenticated)),
        setupStatus: () => Promise.resolve({ ok: true, data: { setupRequired: false } }),
      }),
    });

    expect(await screen.findByText('estado:anonymous')).toBeTruthy();
    expect(screen.getByText('setup:false')).toBeTruthy();
  });

  it('reports an unreachable API when the session check fails', async () => {
    renderProvider({
      client: createIdentityStub({ session: () => Promise.resolve(unreachableFailure()) }),
    });

    expect(await screen.findByText('estado:unreachable')).toBeTruthy();
    expect(screen.getByText('usuario:ninguno')).toBeTruthy();
  });

  it('never trusts a session body that does not match the contract', async () => {
    renderProvider({
      client: createIdentityStub({
        session: () =>
          Promise.resolve({ ok: true, data: { status: 'ok' } as unknown as SessionResponse }),
      }),
    });

    // The body arrived, so the connection is fine: the answer is unusable, not
    // an unreachable API (S26).
    expect(await screen.findByText('estado:unexpected')).toBeTruthy();
    expect(screen.getByText('usuario:ninguno')).toBeTruthy();
  });

  it('reports an unusable session answer as unexpected, not unreachable', async () => {
    renderProvider({
      client: createIdentityStub({ session: () => Promise.resolve(unexpectedFailure()) }),
    });

    expect(await screen.findByText('estado:unexpected')).toBeTruthy();
    expect(screen.getByText('usuario:ninguno')).toBeTruthy();
  });

  it('reports an unusable setup status answer as unexpected, not unreachable', async () => {
    renderProvider({
      client: createIdentityStub({
        session: () => Promise.resolve(httpFailure(401, IDENTITY_ERROR_CODES.unauthenticated)),
        setupStatus: () => Promise.resolve(unexpectedFailure()),
      }),
    });

    expect(await screen.findByText('estado:unexpected')).toBeTruthy();
    expect(screen.getByText('usuario:ninguno')).toBeTruthy();
  });

  it('signs in with the session the API returns', async () => {
    renderProvider({ initialState: ANONYMOUS_LOGIN_STATE });

    fireEvent.click(screen.getByRole('button', { name: 'entrar' }));

    expect(await screen.findByText('estado:authenticated')).toBeTruthy();
    expect(screen.getByText('usuario:Ana Pérez')).toBeTruthy();
  });

  it('keeps the anonymous state when the credentials are rejected', async () => {
    const login = vi.fn(() =>
      Promise.resolve(
        httpFailure(
          401,
          IDENTITY_ERROR_CODES.invalidCredentials,
          IDENTITY_ERROR_MESSAGES.invalidCredentials,
        ),
      ),
    );
    renderProvider({ initialState: ANONYMOUS_LOGIN_STATE, client: createIdentityStub({ login }) });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'entrar' }));
      await Promise.resolve();
    });

    expect(login).toHaveBeenCalledTimes(1);
    expect(screen.getByText('estado:anonymous')).toBeTruthy();
    expect(screen.getByText('usuario:ninguno')).toBeTruthy();
  });

  it('sends a refused setup to the login state with the contract message', async () => {
    const setup = vi.fn(() =>
      Promise.resolve(
        httpFailure(
          409,
          IDENTITY_ERROR_CODES.setupAlreadyCompleted,
          IDENTITY_ERROR_MESSAGES.setupAlreadyCompleted,
        ),
      ),
    );
    renderProvider({ initialState: ANONYMOUS_SETUP_STATE, client: createIdentityStub({ setup }) });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'configurar' }));
      await Promise.resolve();
    });

    expect(setup).toHaveBeenCalledTimes(1);
    expect(screen.getByText('estado:anonymous')).toBeTruthy();
    expect(screen.getByText('setup:false')).toBeTruthy();
    expect(screen.getByText(`aviso:${IDENTITY_ERROR_MESSAGES.setupAlreadyCompleted}`)).toBeTruthy();
  });

  it('signs out when the logout is accepted', async () => {
    renderProvider({ initialState: SIGNED_IN_STATE });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'salir' }));
      await Promise.resolve();
    });

    expect(screen.getByText('estado:anonymous')).toBeTruthy();
    expect(screen.getByText('setup:false')).toBeTruthy();
  });

  it('keeps the session when logout cannot reach the API', async () => {
    const logout = vi.fn(() => Promise.resolve(unreachableFailure()));
    renderProvider({ initialState: SIGNED_IN_STATE, client: createIdentityStub({ logout }) });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'salir' }));
      await Promise.resolve();
    });

    expect(logout).toHaveBeenCalledTimes(1);
    expect(screen.getByText('estado:authenticated')).toBeTruthy();
    expect(screen.getByText('usuario:Ana Pérez')).toBeTruthy();
  });

  it('clears the session when a focus revalidation says it expired', async () => {
    const session = vi.fn(() =>
      Promise.resolve(httpFailure(401, IDENTITY_ERROR_CODES.unauthenticated)),
    );
    renderProvider({ initialState: SIGNED_IN_STATE, client: createIdentityStub({ session }) });

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });

    expect(session).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('estado:anonymous')).toBeTruthy();
  });

  it('does not restore the session when a late focus revalidation lands after logout', async () => {
    let resolveSession: ((result: ApiResult<SessionResponse>) => void) | undefined;
    const session = vi.fn(
      () =>
        new Promise<ApiResult<SessionResponse>>((resolve) => {
          resolveSession = resolve;
        }),
    );
    renderProvider({ initialState: SIGNED_IN_STATE, client: createIdentityStub({ session }) });

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    expect(session).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'salir' }));
      await Promise.resolve();
    });
    expect(screen.getByText('estado:anonymous')).toBeTruthy();

    // The revalidation started before the logout and answers afterwards: its
    // authenticated body must not bring the shell back.
    await act(async () => {
      resolveSession?.({ ok: true, data: TEST_SESSION });
      await Promise.resolve();
    });

    expect(screen.getByText('estado:anonymous')).toBeTruthy();
    expect(screen.getByText('usuario:ninguno')).toBeTruthy();
  });

  it('ends the session when a screen reports a 401', async () => {
    renderProvider({ initialState: SIGNED_IN_STATE });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'expirar' }));
      await Promise.resolve();
    });

    expect(screen.getByText('estado:anonymous')).toBeTruthy();
    expect(screen.getByText('setup:false')).toBeTruthy();
  });

  it('updates the signed-in name without reading the session again', async () => {
    const session = vi.fn(() => Promise.resolve({ ok: true as const, data: TEST_SESSION }));
    renderProvider({ initialState: SIGNED_IN_STATE, client: createIdentityStub({ session }) });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'renombrar' }));
      await Promise.resolve();
    });

    // The header of the shell reads this value, so the rename shows at once (S31).
    expect(screen.getByText('usuario:Ana Pérez Gil')).toBeTruthy();
    expect(screen.getByText('estado:authenticated')).toBeTruthy();
    expect(session).not.toHaveBeenCalled();
  });

  it('boots from the injected state without asking the API', async () => {
    const session = vi.fn(() => Promise.resolve({ ok: true as const, data: TEST_SESSION }));
    renderProvider({ initialState: SIGNED_IN_STATE, client: createIdentityStub({ session }) });

    await act(async () => {
      await Promise.resolve();
    });

    expect(session).not.toHaveBeenCalled();
    expect(screen.getByText('estado:authenticated')).toBeTruthy();
  });
});
