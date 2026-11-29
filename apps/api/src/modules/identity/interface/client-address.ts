import { TrustedProxies, type CidrRange, normalizeAddress } from '../../../platform/net/cidr';

/**
 * Address of the client, for the per-address login throttle (S3).
 *
 * `X-Real-IP` is believed **only** when the peer that opened the connection is a
 * proxy the install declared with `IDENTITY_TRUSTED_PROXY_CIDRS`: nginx sets that
 * header from `$remote_addr` and forwards to the API on the private network, so
 * through the panel each real client keeps its own throttle bucket. Every other
 * peer — including the published API port, where the client talks to the API
 * directly — is counted by its socket address and its header is ignored; letting
 * it choose would allow one client to rotate buckets and to lock out someone
 * else's address.
 *
 * The default is an empty list: trust nobody. In development the Vite proxy is
 * not a declared proxy either, so every request is counted from the loopback,
 * which is exactly one client for this variable's purpose.
 */
export interface ClientAddressRequest {
  readonly headers: Record<string, string | string[] | undefined>;
  readonly socket?: { readonly remoteAddress?: string | undefined } | undefined;
}

/** The declared proxies, parsed once when the module is built. */
export interface ClientAddressPolicy {
  readonly trustedProxies: TrustedProxies;
}

export const CLIENT_ADDRESS_POLICY = Symbol('ClientAddressPolicy');

export function clientAddressPolicyFrom(cidrs: readonly CidrRange[]): ClientAddressPolicy {
  return { trustedProxies: new TrustedProxies(cidrs) };
}

function header(value: string | string[] | undefined): string | undefined {
  const candidate = Array.isArray(value) ? value[0] : value;
  return candidate === undefined || candidate.trim() === '' ? undefined : candidate.trim();
}

export function clientAddress(request: ClientAddressRequest, policy: ClientAddressPolicy): string {
  const peer = normalizeAddress(request.socket?.remoteAddress);
  if (peer !== undefined && policy.trustedProxies.contains(peer)) {
    // Only a well-formed address is accepted: a misconfigured proxy must not be
    // able to write arbitrary text — the audit trail stores this value.
    const forwarded = normalizeAddress(header(request.headers['x-real-ip']));
    if (forwarded !== undefined) {
      return forwarded;
    }
  }
  return peer ?? 'desconocida';
}
