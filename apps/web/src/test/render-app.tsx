import { render, type RenderResult } from '@testing-library/react';
import type { JSX, ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { AppRoutes } from '../app/app-routes';
import { AppProviders } from '../app/providers';
import type { HealthProbe } from '../shared/api/health';

export interface RenderAppOptions {
  /** Health probe injected into the connectivity provider; the default always answers. */
  readonly probe?: HealthProbe;
  readonly route?: string;
}

/**
 * Renders the real route tree and layout at `path` inside a memory router.
 * Tests use it instead of `App` so no browser history or automatic network
 * probe is involved.
 */
export function renderApp(path = '/', options: RenderAppOptions = {}): RenderResult {
  const probe = options.probe ?? (() => Promise.resolve(true));
  return render(<AppAt path={path} probe={probe} />);
}

interface AppAtProps {
  readonly path: string;
  readonly probe: HealthProbe;
}

export function AppAt({ path, probe }: AppAtProps): JSX.Element {
  return (
    <AppProviders probe={probe}>
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
      </MemoryRouter>
    </AppProviders>
  );
}

/** Wraps arbitrary children in the app providers plus a memory router. */
export function renderWithProviders(
  children: ReactNode,
  options: { readonly probe?: HealthProbe } = {},
): RenderResult {
  const probe = options.probe ?? (() => Promise.resolve(true));
  return render(
    <AppProviders probe={probe}>
      <MemoryRouter initialEntries={['/']}>{children}</MemoryRouter>
    </AppProviders>,
  );
}
