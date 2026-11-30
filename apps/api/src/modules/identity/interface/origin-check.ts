/**
 * Cross-site request forgery check of the identity endpoints (S5).
 *
 * A state-changing request is refused when the `Origin` the browser reports is
 * not the origin the request was addressed to. That is the same-origin rule the
 * panel already lives by — it always talks to its own origin, in development
 * through the Vite proxy and in the delivery through nginx — so it costs no
 * configuration list to keep in sync with the deployment.
 *
 * **Host and port are compared; the scheme is not.** The port is part of the
 * origin: a page served from another port of the same machine is a different
 * origin and can be a foreign page, so `Origin: http://127.0.0.1:1` against a
 * server on `127.0.0.1:8180` is refused. The port only matches when the proxy
 * forwards the `Host` it received (`$http_host` in nginx, and the Vite dev proxy
 * keeps it too); a proxy that sends `$host` would drop the port and every real
 * request would be refused, which is why the panel configuration does not do it.
 *
 * The scheme is intentionally ignored: the panel is served over HTTPS by a
 * proxy that terminates TLS and forwards plain HTTP to the API, so the API sees
 * `http` behind a browser `https` origin. Host and port identify the peer that
 * matters; `SameSite=Lax` already keeps the cookie off other sites.
 *
 * A request with no `Origin` is let through on purpose: browsers send it on every
 * POST/PUT/PATCH/DELETE, so a missing one comes from a non-browser client such as
 * `curl` or a health check, which cannot be tricked into replaying a cookie.
 *
 * The explicit default port of either scheme counts as no port (S25): `URL`
 * already drops the default of the origin's own scheme, but the `Host` header has
 * no scheme, and behind a TLS proxy it arrives as `app.local:443` for a browser
 * origin of `https://app.local`. Any other explicit port still has to match.
 */
const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Default ports of the two schemes the panel can be served from. */
const DEFAULT_PORTS = new Set(['80', '443']);

export interface OriginCheckInput {
  readonly method: string;
  readonly origin?: string | undefined;
  readonly host?: string | undefined;
}

interface HostAndPort {
  readonly hostname: string;
  /** Empty when the value carries no explicit port. */
  readonly port: string;
}

/**
 * Host and port of a `Host`-style header value, or `undefined` when unreadable.
 *
 * The port is empty when the value carries none or the default of either scheme,
 * so `app.local`, `app.local:80` and `app.local:443` compare equal to an origin
 * without an explicit port.
 */
function parseHost(host: string): HostAndPort | undefined {
  try {
    const url = new URL(`http://${host.trim()}`);
    return { hostname: url.hostname.toLowerCase(), port: portOf(url) };
  } catch {
    return undefined;
  }
}

/** The explicit port, or empty when it is the implicit one of either scheme. */
function portOf(url: URL): string {
  return DEFAULT_PORTS.has(url.port) ? '' : url.port;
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

  let originHost: HostAndPort;
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return true;
    }
    originHost = { hostname: url.hostname.toLowerCase(), port: portOf(url) };
  } catch {
    // `Origin: null` (opaque origin) and malformed values are not our own.
    return true;
  }

  const requestHost = parseHost(host);
  if (requestHost === undefined) {
    return false;
  }
  return originHost.hostname !== requestHost.hostname || originHost.port !== requestHost.port;
}
