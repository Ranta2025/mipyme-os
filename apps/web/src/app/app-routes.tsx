import type { JSX } from 'react';
import { Route, Routes } from 'react-router';
import { AjustesPage } from '../features/ajustes/pages/ajustes-page';
import { ClientesPage } from '../features/clientes/pages/clientes-page';
import { ComprasPage } from '../features/compras/pages/compras-page';
import { ContabilidadYFiscoPage } from '../features/contabilidad-fisco/pages/contabilidad-fisco-page';
import { DineroPage } from '../features/dinero/pages/dinero-page';
import { InicioPage } from '../features/inicio/pages/inicio-page';
import { InventarioPage } from '../features/inventario/pages/inventario-page';
import { PersonalPage } from '../features/personal/pages/personal-page';
import { ReportesPage } from '../features/reportes/pages/reportes-page';
import { VenderPage } from '../features/vender/pages/vender-page';
import { AppShell } from './layout/app-shell';
import { NotFoundPage } from './pages/not-found-page';
import { OfflinePage } from './pages/offline-page';

/**
 * One route per navigation module. Each module owns its page inside its own
 * feature folder, so the real screen replaces the placeholder in place.
 */
export function AppRoutes(): JSX.Element {
  return (
    <Routes>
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
        <Route path="sin-conexion" element={<OfflinePage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
