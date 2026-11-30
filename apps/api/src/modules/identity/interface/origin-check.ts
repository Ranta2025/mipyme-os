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
 * One default port is implicitly accepted (S25): behind the TLS proxy the browser
 * sends `Origin: https://app.local` with no port while nginx forwards the `Host`
 * it received, `app.local:443`. Only that pair is the same origin. No other port
 * is normalized, default or not, so `Origin: http://app.local:443`, or
 * `https://app.local:80`, against `Host: app.local` is still another origin and
 * stays refused (S5).
 */
const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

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
 * The value is read as `http://`, the scheme the proxy forwards, so the parser
 * drops only its own default: `app.local` and `app.local:80` carry no port, and
 * `app.local:443` keeps the explicit `443` that the TLS case compares (S25).
 */
function parseHost(host: string): HostAndPort | undefined {
  try {
    const url = new URL(`http://${host.trim()}`);
    return { hostname: url.hostname.toLowerCase(), port: url.port };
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

  let originHost: HostAndPort;
  let originIsHttps: boolean;
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return true;
    }
    // `URL` already drops the default port of the origin's own scheme, so a
    // portless `https` origin and `https://app.local:443` both compare as empty.
    originIsHttps = url.protocol === 'https:';
    originHost = { hostname: url.hostname.toLowerCase(), port: url.port };
  } catch {
    // `Origin: null` (opaque origin) and malformed values are not our own.
    return true;
  }

  const requestHost = parseHost(host);
  if (requestHost === undefined) {
    return false;
  }
  if (originHost.hostname !== requestHost.hostname) {
    return true;
  }
  if (originHost.port === requestHost.port) {
    return false;
  }
  // The only implicit port is the 443 a TLS proxy forwards in `Host` for an
  // origin that carries no port at all (S25). Every other difference is foreign.
  return !(originIsHttps && originHost.port === '' && requestHost.port === '443');
}
