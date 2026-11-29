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
 */
export type SessionState =
  | { readonly status: 'loading' }
  | { readonly status: 'unreachable' }
  | { readonly status: 'anonymous'; readonly setupRequired: boolean }
  | { readonly status: 'authenticated'; readonly session: SessionResponse };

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
  /** Boots again: the retry of the unreachable notice. */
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
    return isSessionResponse(session.data)
      ? { status: 'authenticated', session: session.data }
      : { status: 'unreachable' };
  }
  if (!isUnauthenticated(session)) {
    return { status: 'unreachable' };
  }
  const status = await client.setupStatus();
  if (!status.ok) {
    return { status: 'unreachable' };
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
    setState({ status: 'loading' });
    void bootSession(client).then((next) => {
      if (mountedRef.current) {
        setState(next);
      }
    });
  }, [client]);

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
      setState({ status: 'authenticated', session: result.data });
      return result;
    },
    [client],
  );

  const setup = useCallback(
    async (input: SetupRequest): Promise<ApiResult<SessionResponse>> => {
      const result = await client.setup(input);
      if (result.ok) {
        if (!isSessionResponse(result.data)) {
          return unexpectedResult<SessionResponse>();
        }
        setNotice(null);
        setState({ status: 'authenticated', session: result.data });
        return result;
      }
      // The business already exists: setup is refused for good, so the login
      // screen takes over with the contract message.
      if (
        result.failure.kind === 'http' &&
        result.failure.code === IDENTITY_ERROR_CODES.setupAlreadyCompleted
      ) {
        setNotice(IDENTITY_ERROR_MESSAGES.setupAlreadyCompleted);
        setState({ status: 'anonymous', setupRequired: false });
      }
      return result;
    },
    [client],
  );

  const logout = useCallback(async (): Promise<ApiResult<LogoutResponse>> => {
    const result = await client.logout();
    if (result.ok || isUnauthenticated(result)) {
      setNotice(null);
      setState({ status: 'anonymous', setupRequired: false });
    }
    return result;
  }, [client]);

  const reload = useCallback(() => {
    boot();
  }, [boot]);

  // An expired or revoked session must send the user back to the login instead
  // of leaving a shell that only fails on the next request.
  const revalidate = useCallback(() => {
    if (stateRef.current.status !== 'authenticated') {
      return;
    }
    void client.session().then((result) => {
      if (!mountedRef.current) {
        return;
      }
      if (isUnauthenticated(result)) {
        setState({ status: 'anonymous', setupRequired: false });
        return;
      }
      if (result.ok && isSessionResponse(result.data)) {
        setState({ status: 'authenticated', session: result.data });
      }
    });
  }, [client]);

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
      reload,
    }),
    [state, notice, login, setup, logout, reload],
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
