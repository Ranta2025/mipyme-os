import type { JSX, ReactNode } from 'react';
import type { HealthProbe } from '../shared/api/health';
import { ConnectivityProvider } from '../shared/offline/connectivity-provider';
import { ThemeProvider } from '../shared/theme/theme-provider';

export interface AppProvidersProps {
  readonly children: ReactNode;
  /** Health probe override for tests; the app uses `GET /api/v1/health`. */
  readonly probe?: HealthProbe;
}

/** Every cross-cutting provider the shell needs, in one place. */
export function AppProviders({ children, probe }: AppProvidersProps): JSX.Element {
  return (
    <ThemeProvider>
      <ConnectivityProvider probe={probe}>{children}</ConnectivityProvider>
    </ThemeProvider>
  );
}
