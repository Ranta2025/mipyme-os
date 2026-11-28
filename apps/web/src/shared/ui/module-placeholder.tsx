import type { JSX } from 'react';
import type { AppModule } from '../lib/modules';

export interface ModulePlaceholderProps {
  readonly appModule: AppModule;
}

/**
 * Empty page for a module that exists only in the navigation so far. It names
 * the module and says plainly that the screen is not built yet: no business
 * logic, no fake data.
 */
export function ModulePlaceholder({ appModule }: ModulePlaceholderProps): JSX.Element {
  const Icon = appModule.icon;
  return (
    <section aria-labelledby="page-title" className="mx-auto max-w-2xl">
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex size-touch items-center justify-center rounded-panel bg-primary/10 text-primary">
          <Icon aria-hidden="true" className="size-6" />
        </span>
        <div>
          <h1 id="page-title" className="text-2xl font-semibold tracking-tight">
            {appModule.label}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">{appModule.summary}</p>
        </div>
      </div>

      <div className="mt-6 rounded-panel border border-dashed border-border bg-card p-6">
        <p className="inline-flex rounded-control bg-muted px-3 py-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Próximamente
        </p>
        <p className="mt-3 text-sm text-muted-foreground">
          Esta pantalla todavía no tiene funciones. Dejamos listo el lugar y la navegación para la
          próxima fase; mientras tanto, el resto del panel sigue disponible.
        </p>
      </div>
    </section>
  );
}
