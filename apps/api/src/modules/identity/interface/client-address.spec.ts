import { describe, expect, it } from 'vitest';
import { parseCidr, TrustedProxies } from '../../../platform/net/cidr';
import { clientAddress, clientAddressPolicyFrom } from './client-address';

/**
 * S3: the client address is what the per-address throttle counts, so a client
 * must not be able to choose it. `X-Real-IP` is believed only when the peer is a
 * proxy the install declared; every other peer is counted by its socket address.
 */
const LOOPBACK = '127.0.0.1';

function request(peer: string | undefined, headers: Record<string, string> = {}) {
  return {
    headers,
    socket: peer === undefined ? undefined : { remoteAddress: peer },
  };
}

function policy(...cidrs: string[]) {
  return clientAddressPolicyFrom(
    cidrs.flatMap((cidr) => {
      const range = parseCidr(cidr);
      return range === undefined ? [] : [range];
    }),
  );
}

describe('client address (S3)', () => {
  it('counts the socket address and ignores X-Real-IP when no proxy is trusted (default)', () => {
    const trusted = policy();

    expect(clientAddress(request(LOOPBACK, { 'x-real-ip': '10.9.9.9' }), trusted)).toBe(LOOPBACK);
    expect(clientAddress(request('10.1.2.3', { 'x-real-ip': '203.0.113.7' }), trusted)).toBe(
      '10.1.2.3',
    );
  });

  it('believes X-Real-IP when the peer is inside a declared proxy range', () => {
    const trusted = policy('10.0.0.0/8', '127.0.0.1/32');

    expect(clientAddress(request('10.1.2.3', { 'x-real-ip': '203.0.113.7' }), trusted)).toBe(
      '203.0.113.7',
    );
    expect(clientAddress(request(LOOPBACK, { 'x-real-ip': '203.0.113.8' }), trusted)).toBe(
      '203.0.113.8',
    );
  });

  it('ignores a forwarded value that is not an address, so it never reaches the audit trail', () => {
    const trusted = policy('10.0.0.0/8');

    expect(
      clientAddress(request('10.1.2.3', { 'x-real-ip': 'a'.repeat(5000) }), trusted),
    ).toBe('10.1.2.3');
    expect(clientAddress(request('10.1.2.3', { 'x-real-ip': '' }), trusted)).toBe('10.1.2.3');
  });

  it('folds an IPv4-mapped socket address so one range covers both shapes', () => {
    const trusted = policy('10.0.0.0/8');

    expect(clientAddress(request('::ffff:10.1.2.3', { 'x-real-ip': '203.0.113.7' }), trusted)).toBe(
      '203.0.113.7',
    );
    expect(clientAddress(request('::ffff:10.1.2.3'), trusted)).toBe('10.1.2.3');
  });

  it('falls back to a stable placeholder when the peer has no readable address', () => {
    expect(clientAddress(request(undefined), policy())).toBe('desconocida');
    expect(clientAddress(request('no-es-una-ip'), policy())).toBe('desconocida');
  });

  it('parses the configured ranges and rejects the ones that are not a CIDR', () => {
    expect(parseCidr(' 10.0.0.0/8 ')).toEqual({ network: '10.0.0.0', prefix: 8, family: 4 });
    expect(parseCidr('::1/128')).toEqual({ network: '::1', prefix: 128, family: 6 });
    expect(parseCidr('10.0.0.0')).toBeUndefined();
    expect(parseCidr('10.0.0.0/33')).toBeUndefined();
    expect(parseCidr('10.0.0.0/8/9')).toBeUndefined();
    expect(parseCidr('proxies/8')).toBeUndefined();

    const ranges = new TrustedProxies([parseCidr('::1/128'), parseCidr('10.0.0.0/8')].flatMap((r) => r ?? []));
    expect(ranges.contains('::1')).toBe(true);
    expect(ranges.contains('10.4.5.6')).toBe(true);
    expect(ranges.contains('11.4.5.6')).toBe(false);
  });
});
