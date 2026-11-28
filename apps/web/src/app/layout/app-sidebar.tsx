import type { JSX } from 'react';
import { AppNav } from './app-nav';

/**
 * Desktop sidebar. Below `lg` it is hidden by CSS and the mobile drawer takes
 * over; the DOM keeps one navigation region per viewport in practice.
 */
export function AppSidebar(): JSX.Element {
  return (
    <aside className="hidden border-r border-border bg-card lg:sticky lg:top-0 lg:flex lg:h-screen lg:flex-col">
      <div className="flex min-h-touch items-center gap-2 px-5 py-4">
        <span aria-hidden="true" className="flex size-8 items-center justify-center rounded-control bg-primary text-sm font-bold text-primary-foreground">
          M
        </span>
        <span className="text-base font-semibold tracking-tight">MiPyME OS</span>
      </div>
      <nav aria-label="Menú principal" className="flex-1 overflow-y-auto px-3 pb-4">
        <AppNav />
      </nav>
      <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground">
        Panel en construcción · fase 0
      </p>
    </aside>
  );
}
