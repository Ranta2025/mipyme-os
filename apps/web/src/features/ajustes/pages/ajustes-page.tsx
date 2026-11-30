import type { JSX } from 'react';
import { Link, useSearchParams } from 'react-router';
import { MODULES } from '../../../shared/lib/modules';
import { useSession } from '../../../shared/session/session-provider';
import { Button } from '../../../shared/ui/button';
import { canViewUserList } from '../../identidad/lib/permissions';
import { CambiarContrasenaPage } from '../../identidad/pages/cambiar-contrasena-page';
import { UsuariosPage } from '../../identidad/pages/usuarios-page';

/**
 * Settings module. The screens it owns are selected with `?vista=`, so they
 * live under `/ajustes` without touching the app-level route table:
 *
 * - `?vista=usuarios` (S17): the user list and the actions S11 allows.
 * - `?vista=contrasena` (S17): the own password of every role.
 *
 * A role that cannot see the user list still reaches the URL and gets the
 * no-permission screen of `UsuariosPage`, but the hub does not offer it the
 * entry: the S11 capability decides, not a copy of the table (S17).
 */
export function AjustesPage(): JSX.Element {
  const [params] = useSearchParams();
  const { session } = useSession();
  const showsUsers = session !== null && canViewUserList(session.user.role);
  const view = params.get('vista');

  if (view === 'usuarios') {
    return <UsuariosPage />;
  }
  if (view === 'contrasena') {
    return <CambiarContrasenaPage />;
  }

  const ajustes = MODULES['ajustes'];

  return (
    <section aria-labelledby="page-title" className="mx-auto max-w-2xl">
      <h1 id="page-title" className="text-2xl font-semibold tracking-tight">
        {ajustes.label}
      </h1>
      <p className="mt-1 text-sm text-muted-foreground">{ajustes.summary}</p>

      <ul className="mt-6 space-y-3">
        {showsUsers ? (
          <li className="flex flex-wrap items-center justify-between gap-3 rounded-panel border border-border bg-card p-4">
            <div>
              <p className="text-sm font-semibold">Usuarios</p>
              <p className="text-xs text-muted-foreground">
                Altas, roles, desactivación y contraseñas del equipo.
              </p>
            </div>
            <Button asChild variant="outline">
              <Link to="/ajustes?vista=usuarios">Abrir usuarios</Link>
            </Button>
          </li>
        ) : null}
        <li className="flex flex-wrap items-center justify-between gap-3 rounded-panel border border-border bg-card p-4">
          <div>
            <p className="text-sm font-semibold">Cambiar contraseña</p>
            <p className="text-xs text-muted-foreground">Tu contraseña personal del panel.</p>
          </div>
          <Button asChild variant="outline">
            <Link to="/ajustes?vista=contrasena">Cambiar contraseña</Link>
          </Button>
        </li>
      </ul>

      <div className="mt-6 rounded-panel border border-dashed border-border bg-card p-6">
        <p className="inline-flex rounded-control bg-muted px-3 py-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Próximamente
        </p>
        <p className="mt-3 text-sm text-muted-foreground">
          Faltan los ajustes de sucursales y respaldos, que llegan en las próximas fases.
        </p>
      </div>
    </section>
  );
}
