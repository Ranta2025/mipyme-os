import { useMemo, type JSX, type ReactNode } from 'react';
import type { HealthProbe } from '../shared/api/health';
import { createIdentityClient, type IdentityClient } from '../shared/api/identity-client';
import { ConnectivityProvider } from '../shared/offline/connectivity-provider';
import { SessionProvider, type SessionState } from '../shared/session/session-provider';
import { ThemeProvider } from '../shared/theme/theme-provider';

export interface AppProvidersProps {
  readonly children: ReactNode;
  /** Health probe override for tests; the app uses `GET /api/v1/health`. */
  readonly probe?: HealthProbe;
  /** Identity client override for tests; the app talks to the identity endpoints. */
  readonly identity?: IdentityClient;
  /** Boot state override for tests; skips the `GET /auth/session` request. */
  readonly session?: SessionState;
}

/** Every cross-cutting provider the shell needs, in one place. */
export function AppProviders({
  children,
  probe,
  identity,
  session,
}: AppProvidersProps): JSX.Element {
  const client = useMemo(() => identity ?? createIdentityClient(), [identity]);

  return (
    <ThemeProvider>
      <ConnectivityProvider probe={probe}>
        <SessionProvider client={client} initialState={session}>
          {children}
        </SessionProvider>
      </ConnectivityProvider>
    </ThemeProvider>
  );
}
