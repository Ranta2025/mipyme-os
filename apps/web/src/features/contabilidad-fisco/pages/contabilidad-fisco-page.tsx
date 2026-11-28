import type { JSX } from 'react';
import { MODULES } from '../../../shared/lib/modules';
import { ModulePlaceholder } from '../../../shared/ui/module-placeholder';

export function ContabilidadYFiscoPage(): JSX.Element {
  return <ModulePlaceholder appModule={MODULES['contabilidad-fisco']} />;
}
