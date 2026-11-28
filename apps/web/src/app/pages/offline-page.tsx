import type { JSX } from 'react';
import { Link } from 'react-router';
import { useConnectivity } from '../../shared/offline/connectivity-provider';
import { Button } from '../../shared/ui/button';

/**
 * Offline fallback page in Spanish. The service worker keeps the shell cached,
 * so this page also loads with no network; the rest of the panel shows the
 * connection banner until the API answers again.
 */
export function OfflinePage(): JSX.Element {
  const { checkNow } = useConnectivity();

  return (
    <section aria-labelledby="page-title" className="mx-auto max-w-2xl">
      <h1 id="page-title" className="text-2xl font-semibold tracking-tight">
        Sin conexión
      </h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Esta es la página de respaldo cuando no hay red. El panel sigue abierto con lo que ya está
        cargado; los datos nuevos aparecen cuando vuelve la conexión.
      </p>

      <div className="mt-6 rounded-panel border border-border bg-card p-6">
        <h2 className="text-base font-semibold">Qué puedes hacer mientras tanto</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          <li>Revisar las pantallas que ya cargaste.</li>
          <li>Esperar a que vuelva la red: el estado de conexión se actualiza solo.</li>
          <li>Comprobar la conexión cuando quieras, sin recargar la página.</li>
        </ul>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <Button onClick={checkNow}>Comprobar de nuevo</Button>
        <Link className="text-sm font-medium text-primary underline underline-offset-4" to="/">
          Volver al inicio
        </Link>
      </div>
    </section>
  );
}
