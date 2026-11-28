import type { JSX } from 'react';
import { MODULES } from '../../../shared/lib/modules';
import { ModulePlaceholder } from '../../../shared/ui/module-placeholder';

export function InventarioPage(): JSX.Element {
  return <ModulePlaceholder appModule={MODULES['inventario']} />;
}
