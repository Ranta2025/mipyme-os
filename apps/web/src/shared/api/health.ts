import type { HealthResponse } from '@mipyme-os/contracts';

/**
 * Connectivity probe for the always-visible indicator.
 *
 * `GET /api/v1/health` answers 200 even when the database is down, so the probe
 * asks "does the API answer with a health body?". A degraded API is still
 * reachable for the indicator; a network error or a foreign response is not.
 */
export const HEALTH_PATH = '/api/v1/health';

/** Answers whether the API is reachable. Injectable so tests need no network. */
export type HealthProbe = () => Promise<boolean>;

export interface HealthProbeOptions {
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

const DEFAULT_PROBE_TIMEOUT_MS = 5_000;

/**
 * Absolute in production (`VITE_API_BASE_URL`), relative in development so the
 * Vite proxy handles same-origin `/api` requests and no CORS is needed.
 */
export function healthUrl(): string {
  const configured: unknown = import.meta.env['VITE_API_BASE_URL'];
  const base = typeof configured === 'string' ? configured.trim().replace(/\/$/, '') : '';
  return `${base}${HEALTH_PATH}`;
}

export async function probeApiHealth(options: HealthProbeOptions = {}): Promise<boolean> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  if (typeof fetchImpl !== 'function') {
    return false;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(healthUrl(), {
      signal: controller.signal,
      headers: { accept: 'application/json' },
      cache: 'no-store',
    });
    if (!response.ok) {
      return false;
    }
    const body = (await response.json()) as HealthResponse;
    return typeof body.status === 'string';
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
