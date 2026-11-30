import {
  IDENTITY_ERROR_CODES,
  IDENTITY_ERROR_MESSAGES,
  type LoginRequest,
  type LogoutResponse,
  type SessionResponse,
  type SetupRequest,
} from '@mipyme-os/contracts';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type ReactNode,
} from 'react';
import { isUnauthenticated, unexpectedResult, type ApiResult } from '../api/api-result';
import {
  createIdentityClient,
  isSessionResponse,
  type IdentityClient,
} from '../api/identity-client';

/**
 * Session state of the panel.
 *
 * - `loading`: the boot `GET /api/v1/auth/session` is in flight.
 * - `anonymous`: no valid session; `setupRequired` says which public screen wins.
 * - `authenticated`: the shell holds the `SessionResponse`.
 * - `unreachable`: the API did not answer, so no screen may claim a wrong password.
 * - `unexpected`: the API answered a body the panel cannot use, so the
 *   connection is fine and the unreachable copy must not be shown (S26).
 */
export type SessionState =
  | { readonly status: 'loading' }
  | { readonly status: 'unreachable' }
  | { readonly status: 'unexpected' }
  | { readonly status: 'anonymous'; readonly setupRequired: boolean }
  | { readonly status: 'authenticated'; readonly session: SessionResponse };

/** The signed-in user's own data the shell may change without a new session read. */
export interface SessionUserUpdate {
  readonly fullName: string;
}

export interface SessionContextValue {
  readonly status: SessionState['status'];
  /** The signed-in user and business, or `null` outside `authenticated`. */
  readonly session: SessionResponse | null;
  readonly setupRequired: boolean;
  /** Message the next screen must show, for example a refused first-run setup. */
  readonly notice: string | null;
  readonly login: (input: LoginRequest) => Promise<ApiResult<SessionResponse>>;
  readonly setup: (input: SetupRequest) => Promise<ApiResult<SessionResponse>>;
  readonly logout: () => Promise<ApiResult<LogoutResponse>>;
  /**
   * Ends the session locally because the API answered 401: the cookie is gone
   * or the session was revoked, so the shell must return to the login (S8).
   */
  readonly expireSession: () => void;
  /**
   * Replaces the signed-in user's own data after the shell changed it, so the
   * header shows the new name at once (S31). It only applies to `authenticated`
   * and never reads the session again.
   */
  readonly updateSessionUser: (update: SessionUserUpdate) => void;
  /** Boots again: the retry of the unreachable or unexpected notice. */
  readonly reload: () => void;
}

const DEFAULT_CLIENT = createIdentityClient();

const SessionContext = createContext<SessionContextValue | undefined>(undefined);

export interface SessionProviderProps {
  readonly children: ReactNode;
  /** Injectable client; defaults to `fetch` against the identity endpoints. */
  readonly client?: IdentityClient;
  /**
   * Test/SSR seam (like `ThemeProvider.initialTheme`): starts from this state
   * and skips the boot request, so route tests render without a fake server.
   */
  readonly initialState?: SessionState;
  /** Revalidates the session when the window regains focus; on by default. */
  readonly revalidateOnFocus?: boolean;
}

async function bootSession(client: IdentityClient): Promise<SessionState> {
  const session = await client.session();
  if (session.ok) {
    // The body arrived, so the connection is fine: a body that is not a session
    // is an unusable answer, never an unreachable API (S26).
    return isSessionResponse(session.data)
      ? { status: 'authenticated', session: session.data }
      : { status: 'unexpected' };
  }
  if (session.failure.kind === 'unexpected') {
    return { status: 'unexpected' };
  }
  if (!isUnauthenticated(session)) {
    return { status: 'unreachable' };
  }
  const status = await client.setupStatus();
  if (!status.ok) {
    // The same rule for the public setup status read (S26).
    return status.failure.kind === 'unexpected'
      ? { status: 'unexpected' }
      : { status: 'unreachable' };
  }
  return { status: 'anonymous', setupRequired: status.data.setupRequired === true };
}

export function SessionProvider({
  children,
  client = DEFAULT_CLIENT,
  initialState,
  revalidateOnFocus = true,
}: SessionProviderProps): JSX.Element {
  const [state, setState] = useState<SessionState>(() => initialState ?? { status: 'loading' });
  const [notice, setNotice] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const stateRef = useRef<SessionState>(state);
  /**
   * Every transition bumps this counter. A focus revalidation captures it
   * before asking the API, so an answer that arrives after a logout (or a
   * login) is dropped instead of overwriting the newer state.
   */
  const generationRef = useRef(0);

  const commit = useCallback((next: SessionState) => {
    generationRef.current += 1;
    stateRef.current = next;
    setState(next);
  }, []);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const boot = useCallback(() => {
    commit({ status: 'loading' });
    void bootSession(client).then((next) => {
      if (mountedRef.current) {
        commit(next);
      }
    });
  }, [client, commit]);

  const injectedRef = useRef(initialState !== undefined);
  useEffect(() => {
    if (!injectedRef.current) {
      boot();
    }
  }, [boot]);

  const login = useCallback(
    async (input: LoginRequest): Promise<ApiResult<SessionResponse>> => {
      const result = await client.login(input);
      if (!result.ok) {
        return result;
      }
      if (!isSessionResponse(result.data)) {
        return unexpectedResult<SessionResponse>();
      }
      setNotice(null);
      commit({ status: 'authenticated', session: result.data });
      return result;
    },
    [client, commit],
  );

  const setup = useCallback(
    async (input: SetupRequest): Promise<ApiResult<SessionResponse>> => {
      const result = await client.setup(input);
      if (result.ok) {
        if (!isSessionResponse(result.data)) {
          return unexpectedResult<SessionResponse>();
        }
        setNotice(null);
        commit({ status: 'authenticated', session: result.data });
        return result;
      }
      // The business already exists: setup is refused for good, so the login
      // screen takes over with the contract message.
      if (
        result.failure.kind === 'http' &&
        result.failure.code === IDENTITY_ERROR_CODES.setupAlreadyCompleted
      ) {
        setNotice(IDENTITY_ERROR_MESSAGES.setupAlreadyCompleted);
        commit({ status: 'anonymous', setupRequired: false });
      }
      return result;
    },
    [client, commit],
  );

  const logout = useCallback(async (): Promise<ApiResult<LogoutResponse>> => {
    const result = await client.logout();
    if (result.ok || isUnauthenticated(result)) {
      setNotice(null);
      commit({ status: 'anonymous', setupRequired: false });
    }
    return result;
  }, [client, commit]);

  const expireSession = useCallback(() => {
    setNotice(null);
    commit({ status: 'anonymous', setupRequired: false });
  }, [commit]);

  const updateSessionUser = useCallback(
    (update: SessionUserUpdate) => {
      const current = stateRef.current;
      if (current.status !== 'authenticated') {
        return;
      }
      commit({
        status: 'authenticated',
        session: { ...current.session, user: { ...current.session.user, ...update } },
      });
    },
    [commit],
  );

  const reload = useCallback(() => {
    boot();
  }, [boot]);

  // An expired or revoked session must send the user back to the login instead
  // of leaving a shell that only fails on the next request.
  const revalidate = useCallback(() => {
    if (stateRef.current.status !== 'authenticated') {
      return;
    }
    const generation = generationRef.current;
    void client.session().then((result) => {
      // A logout, a login or another transition happened meanwhile: this answer
      // belongs to a session that is no longer current (S8).
      if (
        !mountedRef.current ||
        generation !== generationRef.current ||
        stateRef.current.status !== 'authenticated'
      ) {
        return;
      }
      if (isUnauthenticated(result)) {
        commit({ status: 'anonymous', setupRequired: false });
        return;
      }
      if (result.ok && isSessionResponse(result.data)) {
        commit({ status: 'authenticated', session: result.data });
      }
    });
  }, [client, commit]);

  useEffect(() => {
    if (!revalidateOnFocus) {
      return;
    }
    const handleFocus = (): void => {
      revalidate();
    };
    window.addEventListener('focus', handleFocus);
    return () => {
      window.removeEventListener('focus', handleFocus);
    };
  }, [revalidate, revalidateOnFocus]);

  const value = useMemo<SessionContextValue>(
    () => ({
      status: state.status,
      session: state.status === 'authenticated' ? state.session : null,
      setupRequired: state.status === 'anonymous' ? state.setupRequired : false,
      notice,
      login,
      setup,
      logout,
      expireSession,
      updateSessionUser,
      reload,
    }),
    [state, notice, login, setup, logout, expireSession, updateSessionUser, reload],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const context = useContext(SessionContext);
  if (context === undefined) {
    throw new Error('useSession debe usarse dentro de SessionProvider');
  }
  return context;
}
