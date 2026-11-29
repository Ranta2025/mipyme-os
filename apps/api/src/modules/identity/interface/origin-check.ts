/**
 * Cross-site request forgery check of the identity endpoints (S5).
 *
 * A state-changing request is refused when the `Origin` the browser reports is
 * not the host the request was addressed to. That is the same-origin rule the
 * panel already lives by — it always talks to its own origin, in development
 * through the Vite proxy and in the delivery through nginx — so it costs no
 * configuration list to keep in sync with the deployment.
 *
 * Only the host is compared, not the port: the panel proxy forwards `Host`
 * without its port (`$host` in nginx), so comparing ports would refuse every
 * real request of the delivered stack. A page on another port of the same host
 * is not a cross-site attacker in this threat model (it would need to run on the
 * machine the cashier uses), and `SameSite=Lax` already stops the cookie from a
 * different site from being sent at all.
 *
 * A request with no `Origin` is let through on purpose: browsers send it on every
 * POST/PUT/PATCH/DELETE, so a missing one comes from a non-browser client such as
 * `curl` or a health check, which cannot be tricked into replaying a cookie.
 */
const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export interface OriginCheckInput {
  readonly method: string;
  readonly origin?: string | undefined;
  readonly host?: string | undefined;
}

/** Host of a `Host`-style header value, or `undefined` when it cannot be read. */
function hostnameOf(host: string): string | undefined {
  try {
    return new URL(`http://${host.trim()}`).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

export function isForeignOrigin(input: OriginCheckInput): boolean {
  if (!STATE_CHANGING_METHODS.has(input.method.toUpperCase())) {
    return false;
  }
  const origin = input.origin?.trim();
  if (origin === undefined || origin === '') {
    return false;
  }
  const host = input.host?.trim();
  if (host === undefined || host === '') {
    // Nothing to compare against: the request did not come through a proxy that
    // reports the addressed host, so the origin cannot be verified or refuted.
    return false;
  }

  let originHost: string;
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return true;
    }
    originHost = url.hostname.toLowerCase();
  } catch {
    // `Origin: null` (opaque origin) and malformed values are not our own.
    return true;
  }

  const requestHost = hostnameOf(host);
  if (requestHost === undefined) {
    return false;
  }
  return originHost !== requestHost;
}
