import { render, type RenderResult } from '@testing-library/react';
import type { JSX, ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { AppRoutes } from '../app/app-routes';
import { AppProviders } from '../app/providers';
import type { HealthProbe } from '../shared/api/health';
import type { IdentityClient } from '../shared/api/identity-client';
import type { SessionState } from '../shared/session/session-provider';
import { SIGNED_IN_STATE, createIdentityStub } from './identity-fixtures';

export interface RenderAppOptions {
  /** Health probe injected into the connectivity provider; the default always answers. */
  readonly probe?: HealthProbe;
  readonly route?: string;
  /** Identity client for the screens' actions; the default answers like a healthy API. */
  readonly identity?: IdentityClient;
  /** Boot state; the default is a signed-in owner, so the shell tests render at once. */
  readonly session?: SessionState;
}

/**
 * Renders the real route tree and layout at `path` inside a memory router and
 * the real providers, with the API replaced at the client boundary. Tests use
 * it instead of `App` so no browser history or automatic network probe is
 * involved.
 */
export function renderApp(path = '/', options: RenderAppOptions = {}): RenderResult {
  const probe = options.probe ?? (() => Promise.resolve(true));
  return render(
    <AppAt
      path={path}
      probe={probe}
      identity={options.identity ?? createIdentityStub()}
      session={options.session ?? SIGNED_IN_STATE}
    />,
  );
}

interface AppAtProps {
  readonly path: string;
  readonly probe: HealthProbe;
  readonly identity: IdentityClient;
  readonly session: SessionState;
}

export function AppAt({ path, probe, identity, session }: AppAtProps): JSX.Element {
  return (
    <AppProviders probe={probe} identity={identity} session={session}>
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
      </MemoryRouter>
    </AppProviders>
  );
}

/** Wraps arbitrary children in the app providers plus a memory router. */
export function renderWithProviders(
  children: ReactNode,
  options: { readonly probe?: HealthProbe; readonly identity?: IdentityClient } = {},
): RenderResult {
  const probe = options.probe ?? (() => Promise.resolve(true));
  return render(
    <AppProviders
      probe={probe}
      identity={options.identity ?? createIdentityStub()}
      session={SIGNED_IN_STATE}
    >
      <MemoryRouter initialEntries={['/']}>{children}</MemoryRouter>
    </AppProviders>,
  );
}
