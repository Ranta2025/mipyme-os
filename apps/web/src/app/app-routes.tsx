import type { JSX } from 'react';
import { Route, Routes } from 'react-router';
import { AjustesPage } from '../features/ajustes/pages/ajustes-page';
import { ClientesPage } from '../features/clientes/pages/clientes-page';
import { ComprasPage } from '../features/compras/pages/compras-page';
import { ContabilidadYFiscoPage } from '../features/contabilidad-fisco/pages/contabilidad-fisco-page';
import { DineroPage } from '../features/dinero/pages/dinero-page';
import { ConfiguracionInicialPage } from '../features/identidad/pages/configuracion-inicial-page';
import { IniciarSesionPage } from '../features/identidad/pages/iniciar-sesion-page';
import { LoginRoute } from '../features/identidad/routing/login-route';
import { RequireSession } from '../features/identidad/routing/require-session';
import { SetupRoute } from '../features/identidad/routing/setup-route';
import { IDENTITY_ROUTES } from '../features/identidad/lib/routes';
import { useSession } from '../shared/session/session-provider';
import { InicioPage } from '../features/inicio/pages/inicio-page';
import { InventarioPage } from '../features/inventario/pages/inventario-page';
import { PersonalPage } from '../features/personal/pages/personal-page';
import { ReportesPage } from '../features/reportes/pages/reportes-page';
import { VenderPage } from '../features/vender/pages/vender-page';
import { AppShell } from './layout/app-shell';
import { NotFoundPage } from './pages/not-found-page';
import { OfflinePage } from './pages/offline-page';

/**
 * Offline help of S26. It sits outside `RequireSession` so the visitor whose API
 * is down at boot can still reach it, while a signed-in user keeps the shell
 * around the same page.
 */
function OfflineRoute(): JSX.Element {
  const { status } = useSession();

  if (status === 'authenticated') {
    return (
      <AppShell>
        <OfflinePage />
      </AppShell>
    );
  }

  return (
    <main className="min-h-screen bg-background px-4 py-8 text-foreground">
      <div className="mx-auto w-full max-w-2xl">
        <OfflinePage />
      </div>
    </main>
  );
}

/**
 * One route per navigation module, plus the two screens that exist without a
 * session. The setup and login pages live outside the shell layout: without a
 * session no module screen is reachable, so nothing renders navigation for a
 * visitor who is not signed in.
 */
export function AppRoutes(): JSX.Element {
  return (
    <Routes>
      <Route
        path={IDENTITY_ROUTES.setup}
        element={
          <SetupRoute>
            <ConfiguracionInicialPage />
          </SetupRoute>
        }
      />
      <Route
        path={IDENTITY_ROUTES.login}
        element={
          <LoginRoute>
            <IniciarSesionPage />
          </LoginRoute>
        }
      />

      <Route path={IDENTITY_ROUTES.offline} element={<OfflineRoute />} />

      <Route element={<RequireSession />}>
        <Route element={<AppShell />}>
          <Route index element={<InicioPage />} />
          <Route path="vender" element={<VenderPage />} />
          <Route path="inventario" element={<InventarioPage />} />
          <Route path="compras" element={<ComprasPage />} />
          <Route path="clientes" element={<ClientesPage />} />
          <Route path="dinero" element={<DineroPage />} />
          <Route path="personal" element={<PersonalPage />} />
          <Route path="contabilidad-fisco" element={<ContabilidadYFiscoPage />} />
          <Route path="reportes" element={<ReportesPage />} />
          <Route path="ajustes" element={<AjustesPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Route>
    </Routes>
  );
}
