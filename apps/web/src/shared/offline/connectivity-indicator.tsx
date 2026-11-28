import type { JSX } from 'react';
import { cn } from '../lib/cn';
import { Button } from '../ui/button';
import { useConnectivity, type ConnectivityStatus } from './connectivity-provider';

const STATUS_LABELS: Readonly<Record<ConnectivityStatus, string>> = {
  online: 'En línea',
  offline: 'Sin conexión',
  'api-unreachable': 'API inalcanzable',
};

const STATUS_DETAILS: Readonly<Record<ConnectivityStatus, string>> = {
  online: 'El servidor responde.',
  offline: 'El navegador no tiene red. Los datos se actualizarán al reconectar.',
  'api-unreachable': 'Hay red, pero el servidor no responde. Revisa que la API esté encendida.',
};

const STATUS_DOTS: Readonly<Record<ConnectivityStatus, string>> = {
  online: 'bg-success',
  offline: 'bg-muted-foreground',
  'api-unreachable': 'bg-warning',
};

/**
 * Always-visible connection status: browser online/offline events combined
 * with a periodic API health probe. The status and the pending count share a
 * polite live region, so a screen reader hears a change without losing focus;
 * the retry button stays outside the region because it is interactive.
 */
export function ConnectivityIndicator(): JSX.Element {
  const { status, pendingOperations, checkNow } = useConnectivity();

  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-control border border-border bg-card px-3 py-1.5 text-xs"
      title={STATUS_DETAILS[status]}
    >
      <span
        role="status"
        aria-live="polite"
        aria-label="Estado de conexión"
        className="flex flex-wrap items-center gap-x-2 gap-y-1"
      >
        <span className="flex items-center gap-2 font-medium">
          <span aria-hidden="true" className={cn('size-2 rounded-full', STATUS_DOTS[status])} />
          {STATUS_LABELS[status]}
        </span>
        <span className="text-muted-foreground">{pendingOperations} operaciones pendientes</span>
        <span className="sr-only">{STATUS_DETAILS[status]}</span>
      </span>
      {status === 'online' ? null : (
        <Button variant="outline" size="sm" onClick={checkNow} className="h-8 min-h-8 px-2">
          Comprobar ahora
        </Button>
      )}
    </div>
  );
}
