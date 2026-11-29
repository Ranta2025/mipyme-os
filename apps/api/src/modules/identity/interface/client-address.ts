/**
 * Address of the client, for the per-address login throttle (S3).
 *
 * Behind the panel proxy the socket address is nginx, so `X-Real-IP` — which nginx
 * sets from `$remote_addr` and a client cannot append to — wins when present. In
 * development the Vite proxy does not set it and every request comes from the
 * loopback, which is exactly one client for this variable's purpose.
 */
export interface ClientAddressRequest {
  readonly headers: Record<string, string | string[] | undefined>;
  readonly socket?: { readonly remoteAddress?: string | undefined } | undefined;
}

function header(value: string | string[] | undefined): string | undefined {
  const candidate = Array.isArray(value) ? value[0] : value;
  return candidate === undefined || candidate.trim() === '' ? undefined : candidate.trim();
}

export function clientAddress(request: ClientAddressRequest): string {
  return header(request.headers['x-real-ip']) ?? request.socket?.remoteAddress ?? 'desconocida';
}
