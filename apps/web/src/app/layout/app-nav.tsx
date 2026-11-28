import { NavLink } from 'react-router';
import type { JSX } from 'react';
import { cn } from '../../shared/lib/cn';
import { APP_MODULES } from '../../shared/lib/modules';

export interface AppNavProps {
  /** Called after a link is followed; the mobile drawer closes itself with it. */
  readonly onNavigate?: () => void;
}

/**
 * The ten modules, grouped by the work they support. `NavLink` marks the
 * current page with `aria-current="page"` for browsers and screen readers.
 */
export function AppNav({ onNavigate }: AppNavProps): JSX.Element {
  return (
    <ul className="flex flex-col gap-1">
      {APP_MODULES.map((appModule) => {
        const Icon = appModule.icon;
        return (
          <li key={appModule.id}>
            <NavLink
              to={appModule.path}
              end={appModule.path === '/'}
              onClick={onNavigate}
              className={({ isActive }) =>
                cn(
                  'flex min-h-touch items-center gap-3 rounded-control px-3 py-2 text-sm font-medium transition-colors',
                  isActive
                    ? 'bg-primary/10 text-primary'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                )
              }
            >
              <Icon aria-hidden="true" className="size-5 shrink-0" />
              <span>{appModule.label}</span>
            </NavLink>
          </li>
        );
      })}
    </ul>
  );
}
