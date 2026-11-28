import type { JSX } from 'react';
import { BrowserRouter } from 'react-router';
import { AppRoutes } from './app-routes';
import { AppProviders } from './providers';

/**
 * Application root: cross-cutting providers plus the route tree. Product
 * screens replace the module placeholders one at a time (docs/plan.md).
 */
export function App(): JSX.Element {
  return (
    <AppProviders>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </AppProviders>
  );
}
