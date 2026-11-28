import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type ReactNode,
} from 'react';
import { probeApiHealth, type HealthProbe } from '../api/health';

/**
 * Connection state shown in the app shell.
 * - `offline`: the browser reports no network at all.
 * - `api-unreachable`: the browser has network, but the API does not answer.
 * - `online`: the last health probe answered.
 */
export type ConnectivityStatus = 'online' | 'offline' | 'api-unreachable';

export interface ConnectivityContextValue {
  readonly status: ConnectivityStatus;
  /**
   * Slot for the phase 2 offline sales queue. It is always 0 here: this phase
   * ships no queue, only the reserved counter.
   */
  readonly pendingOperations: number;
  /** Probes the API immediately (the indicator offers it as "Comprobar ahora"). */
  readonly checkNow: () => void;
}

const DEFAULT_POLL_INTERVAL_MS = 30_000;

const ConnectivityContext = createContext<ConnectivityContextValue | undefined>(undefined);

export interface ConnectivityProviderProps {
  readonly children: ReactNode;
  /** Injectable probe; defaults to `GET /api/v1/health`. */
  readonly probe?: HealthProbe;
  readonly pollIntervalMs?: number;
}

export function ConnectivityProvider({
  children,
  probe = probeApiHealth,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
}: ConnectivityProviderProps): JSX.Element {
  const [browserOnline, setBrowserOnline] = useState<boolean>(
    () => typeof navigator === 'undefined' || navigator.onLine !== false,
  );
  const [apiReachable, setApiReachable] = useState<boolean | null>(null);
  const mountedRef = useRef(true);

  const runProbe = useCallback(() => {
    probe()
      .then((reachable) => {
        if (mountedRef.current) {
          setApiReachable(reachable);
        }
      })
      .catch(() => {
        if (mountedRef.current) {
          setApiReachable(false);
        }
      });
  }, [probe]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    runProbe();
  }, [runProbe, browserOnline]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (window.navigator.onLine) {
        runProbe();
      }
    }, pollIntervalMs);
    return () => {
      window.clearInterval(timer);
    };
  }, [runProbe, pollIntervalMs]);

  useEffect(() => {
    const handleOnline = (): void => setBrowserOnline(true);
    const handleOffline = (): void => setBrowserOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const checkNow = useCallback(() => {
    setApiReachable(null);
    runProbe();
  }, [runProbe]);

  const status: ConnectivityStatus = !browserOnline
    ? 'offline'
    : apiReachable === false
      ? 'api-unreachable'
      : 'online';

  const value = useMemo<ConnectivityContextValue>(
    () => ({ status, pendingOperations: 0, checkNow }),
    [status, checkNow],
  );

  return <ConnectivityContext.Provider value={value}>{children}</ConnectivityContext.Provider>;
}

export function useConnectivity(): ConnectivityContextValue {
  const context = useContext(ConnectivityContext);
  if (context === undefined) {
    throw new Error('useConnectivity debe usarse dentro de ConnectivityProvider');
  }
  return context;
}
