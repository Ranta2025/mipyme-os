import { BlockList, isIP } from 'node:net';

/**
 * IPv4/IPv6 ranges, used to decide whether the peer of a request is a proxy
 * whose forwarded client address can be trusted (S3).
 *
 * `node:net` already ships the matcher (`BlockList`), so no dependency and no
 * hand-written address arithmetic: this module only parses the textual CIDR, so
 * the configuration can reject a typo at boot instead of silently trusting the
 * wrong range.
 */
export interface CidrRange {
  /** Network address as written, lower-cased. */
  readonly network: string;
  /** Bits of the network part: `8` for `10.0.0.0/8`. */
  readonly prefix: number;
  readonly family: 4 | 6;
}

const IPV4_MAPPED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/iu;

/** `10.0.0.0/8`, or `undefined` when the value is not a CIDR. */
export function parseCidr(value: string): CidrRange | undefined {
  const parts = value.trim().split('/');
  if (parts.length !== 2) {
    return undefined;
  }
  const [network = '', prefixText = ''] = parts;
  const family = isIP(network);
  if (family !== 4 && family !== 6) {
    return undefined;
  }
  if (!/^\d{1,3}$/u.test(prefixText)) {
    return undefined;
  }
  const prefix = Number(prefixText);
  if (prefix > (family === 4 ? 32 : 128)) {
    return undefined;
  }
  return { network: network.toLowerCase(), prefix, family };
}

/**
 * A single canonical IP address, or `undefined` when the value is not one.
 *
 * IPv4 addresses seen through an IPv6 socket arrive as `::ffff:127.0.0.1`; they
 * are folded back to IPv4 so one configured range covers both shapes.
 */
export function normalizeAddress(address: string | undefined): string | undefined {
  const value = address?.trim();
  if (value === undefined || value === '') {
    return undefined;
  }
  const mapped = IPV4_MAPPED.exec(value);
  const candidate = mapped?.[1] ?? value;
  return isIP(candidate) === 0 ? undefined : candidate;
}

/**
 * The configured proxy ranges, ready to match a peer address.
 *
 * Empty means every peer is a client and every forwarding header is ignored:
 * the default has to be the safe one, because trusting a header from a peer
 * that is not a proxy lets that peer choose its own throttle bucket.
 */
export class TrustedProxies {
  private readonly ranges = new BlockList();

  constructor(cidrs: readonly CidrRange[]) {
    for (const range of cidrs) {
      this.ranges.addSubnet(range.network, range.prefix, range.family === 4 ? 'ipv4' : 'ipv6');
    }
  }

  contains(address: string | undefined): boolean {
    const candidate = normalizeAddress(address);
    if (candidate === undefined) {
      return false;
    }
    return this.ranges.check(candidate, isIP(candidate) === 4 ? 'ipv4' : 'ipv6');
  }
}
