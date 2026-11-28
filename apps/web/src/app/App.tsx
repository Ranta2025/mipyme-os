import type { ApiPlaceholderResponse } from '@mipyme-os/contracts';
import type { JSX } from 'react';

const apiPlaceholder: ApiPlaceholderResponse = { app: 'MiPyME OS API', status: 'ok' };

/**
 * Placeholder screen proving the web app boots and shares types with the API.
 * Product screens arrive after the UI mockups (phase 0, task T5).
 */
export function App(): JSX.Element {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-slate-50 p-8 text-center text-slate-900">
      <h1 className="text-4xl font-semibold tracking-tight">MiPyME OS</h1>
      <p className="max-w-md text-lg text-slate-600">
        Gestión integral para empresas privadas cubanas. La aplicación está en construcción: esta
        fase solo deja el monorepo listo.
      </p>
      <p className="text-sm text-slate-500">API conectada: {apiPlaceholder.app}</p>
    </main>
  );
}
