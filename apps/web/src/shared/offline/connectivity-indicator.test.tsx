import { act, fireEvent, render, screen } from '@testing-library/react';
import type { JSX } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HealthProbe } from '../api/health';
import { ConnectivityIndicator } from './connectivity-indicator';
import {
  ConnectivityProvider,
  useConnectivity,
  type ConnectivityStatus,
} from './connectivity-provider';

function renderIndicator(probe: HealthProbe): void {
  render(
    <ConnectivityProvider probe={probe}>
      <ConnectivityIndicator />
    </ConnectivityProvider>,
  );
}

function goOffline(): void {
  act(() => {
    window.dispatchEvent(new Event('offline'));
  });
}

function goOnline(): void {
  act(() => {
    window.dispatchEvent(new Event('online'));
  });
}

beforeEach(() => {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ConnectivityIndicator', () => {
  it('shows en línea with the reserved pending count when the API answers', async () => {
    renderIndicator(() => Promise.resolve(true));

    expect(await screen.findByText('En línea')).toBeTruthy();
    expect(screen.getByText('0 operaciones pendientes')).toBeTruthy();
  });

  it('is announced as a polite live status region', async () => {
    renderIndicator(() => Promise.resolve(true));

    const status = screen.getByRole('status', { name: 'Estado de conexión' });
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(await screen.findByText('En línea')).toBeTruthy();
  });

  it('switches to sin conexión when the browser goes offline', async () => {
    renderIndicator(() => Promise.resolve(true));
    expect(await screen.findByText('En línea')).toBeTruthy();

    goOffline();

    expect(await screen.findByText('Sin conexión')).toBeTruthy();
    expect(screen.queryByText('En línea')).toBeNull();
  });

  it('reports API inalcanzable when the health probe fails, and recovers on demand', async () => {
    let reachable = false;
    renderIndicator(() => Promise.resolve(reachable));

    expect(await screen.findByText('API inalcanzable')).toBeTruthy();

    reachable = true;
    fireEvent.click(screen.getByRole('button', { name: 'Comprobar ahora' }));

    expect(await screen.findByText('En línea')).toBeTruthy();
  });

  it('probes again when the browser comes back online', async () => {
    let reachable = false;
    renderIndicator(() => Promise.resolve(reachable));
    expect(await screen.findByText('API inalcanzable')).toBeTruthy();

    goOffline();
    expect(await screen.findByText('Sin conexión')).toBeTruthy();

    reachable = true;
    goOnline();

    expect(await screen.findByText('En línea')).toBeTruthy();
  });
});

describe('ConnectivityProvider', () => {
  it('keeps the phase-2 pending operations slot at zero without queue logic', async () => {
    let observed: { status: ConnectivityStatus; pendingOperations: number } | undefined;

    function Probe(): JSX.Element {
      const { status, pendingOperations } = useConnectivity();
      observed = { status, pendingOperations };
      return <p>{status}</p>;
    }

    render(
      <ConnectivityProvider probe={() => Promise.resolve(true)}>
        <Probe />
      </ConnectivityProvider>,
    );

    expect(await screen.findByText('online')).toBeTruthy();
    expect(observed).toEqual({ status: 'online', pendingOperations: 0 });
  });
});
