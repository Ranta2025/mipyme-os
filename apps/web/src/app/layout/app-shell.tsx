import { Link, Outlet } from 'react-router';
import type { JSX, ReactNode } from 'react';
import { SessionMenu } from '../../features/identidad/ui/session-menu';
import { ConnectivityIndicator } from '../../shared/offline/connectivity-indicator';
import { useConnectivity } from '../../shared/offline/connectivity-provider';
import { ThemeToggle } from '../../shared/theme/theme-toggle';
import { AppMenuDrawer } from './app-menu-drawer';
import { AppSidebar } from './app-sidebar';

/**
 * Page of a route rendered outside the guarded outlet, like the offline help
 * of S26; omitted, the shell renders the matched child route as usual.
 */
export interface AppShellProps {
  readonly children?: ReactNode;
}

/**
 * Responsive shell: sidebar on desktop, drawer on mobile, and a header that
 * always shows the connection status, the theme toggle and the signed-in user.
 */
export function AppShell({ children }: AppShellProps): JSX.Element {
  const { status } = useConnectivity();

  return (
    <div className="min-h-screen bg-background text-foreground">
      <a
        href="#contenido"
        className="sr-only rounded-control bg-primary px-4 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60]"
      >
        Saltar al contenido
      </a>

      <div className="lg:grid lg:min-h-screen lg:grid-cols-[17rem_minmax(0,1fr)]">
        <AppSidebar />

        <div className="flex min-h-screen flex-col">
          <header className="sticky top-0 z-30 flex flex-wrap items-center gap-2 border-b border-border bg-background/95 px-4 py-2 backdrop-blur lg:px-6">
            <div className="flex items-center gap-2 lg:hidden">
              <AppMenuDrawer />
              <span className="text-sm font-semibold tracking-tight">MiPyME OS</span>
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <ConnectivityIndicator />
              <ThemeToggle />
              <SessionMenu />
            </div>
          </header>

          {status === 'online' ? null : (
            <div className="border-b border-border bg-muted px-4 py-2 text-sm text-muted-foreground lg:px-6">
              <p>
                {status === 'offline'
                  ? 'Estás sin conexión: el panel sigue abierto, pero los datos no se actualizan.'
                  : 'La API no responde: revisa que el servicio esté encendido.'}
              </p>
              <Link
                to="/sin-conexion"
                className="font-medium text-primary underline underline-offset-4"
              >
                Ver qué hacer sin conexión
              </Link>
            </div>
          )}

          <main id="contenido" className="flex-1 px-4 py-6 sm:px-6 lg:px-8">
            {children ?? <Outlet />}
          </main>
        </div>
      </div>
    </div>
  );
}
