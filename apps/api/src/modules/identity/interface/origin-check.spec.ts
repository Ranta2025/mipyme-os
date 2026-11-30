import { describe, expect, it } from 'vitest';
import { isForeignOrigin } from './origin-check';

/**
 * S5: a state-changing request from a foreign origin is refused. Browsers always
 * send `Origin` on POST/PUT/PATCH/DELETE, so a missing one comes from a
 * non-browser client that cannot be tricked into sending the cookie.
 *
 * Host **and** port are compared: another port of the same machine is another
 * origin. The scheme is not compared, because a TLS-terminating proxy in front of
 * the API makes the browser's `https` origin reach the API as plain HTTP. The
 * explicit default port of either scheme is the implicit one (S25): behind a TLS
 * proxy the browser sends `Origin: https://app.local` while the forwarded `Host`
 * says `app.local:443`.
 */
describe('CSRF origin check (S5)', () => {
  it('does not look at the origin of a safe method', () => {
    expect(
      isForeignOrigin({ method: 'GET', origin: 'https://malo.example', host: 'app.local:8180' }),
    ).toBe(false);
    expect(
      isForeignOrigin({ method: 'HEAD', origin: 'https://malo.example', host: 'app.local:8180' }),
    ).toBe(false);
  });

  it('allows a state-changing request whose origin is the app itself', () => {
    expect(
      isForeignOrigin({ method: 'POST', origin: 'http://app.local:8180', host: 'app.local:8180' }),
    ).toBe(false);
  });

  it('refuses the same host on another port', () => {
    expect(
      isForeignOrigin({ method: 'POST', origin: 'http://127.0.0.1:1', host: '127.0.0.1:8180' }),
    ).toBe(true);
    expect(
      isForeignOrigin({ method: 'POST', origin: 'http://app.local:5173', host: 'app.local:8180' }),
    ).toBe(true);
    // The proxy used to strip the port from Host; that shape is ambiguous now and
    // is refused on purpose, which is why nginx forwards `$http_host`.
    expect(
      isForeignOrigin({ method: 'POST', origin: 'http://app.local:8180', host: 'app.local' }),
    ).toBe(true);
  });

  it('ignores the scheme, so a TLS-terminating proxy keeps working', () => {
    expect(
      isForeignOrigin({ method: 'POST', origin: 'https://app.local', host: 'app.local' }),
    ).toBe(false);
    expect(
      isForeignOrigin({ method: 'POST', origin: 'https://app.local:8180', host: 'app.local:8180' }),
    ).toBe(false);
  });

  it('allows the ports to match with no explicit port on either side', () => {
    expect(
      isForeignOrigin({ method: 'POST', origin: 'http://app.local', host: 'app.local' }),
    ).toBe(false);
  });

  it('accepts an explicit default port in Host as the implicit one (S25)', () => {
    // The TLS proxy terminates https and forwards `$http_host`, so the API reads
    // `app.local:443` while the browser's origin carries no port at all.
    expect(
      isForeignOrigin({ method: 'POST', origin: 'https://app.local', host: 'app.local:443' }),
    ).toBe(false);
    expect(
      isForeignOrigin({ method: 'POST', origin: 'https://app.local:443', host: 'app.local' }),
    ).toBe(false);
    expect(
      isForeignOrigin({ method: 'POST', origin: 'http://app.local', host: 'app.local:80' }),
    ).toBe(false);
    expect(
      isForeignOrigin({ method: 'POST', origin: 'http://app.local:80', host: 'app.local' }),
    ).toBe(false);
    // A plain HTTP install published on 80 through the panel proxy.
    expect(
      isForeignOrigin({ method: 'DELETE', origin: 'http://app.local', host: 'app.local:80' }),
    ).toBe(false);
    expect(isForeignOrigin({ method: 'POST', origin: 'https://[::1]', host: '[::1]:443' })).toBe(
      false,
    );
  });

  it('still refuses a non-default explicit port against an implicit one (S25)', () => {
    expect(
      isForeignOrigin({ method: 'POST', origin: 'https://app.local:8443', host: 'app.local:443' }),
    ).toBe(true);
    expect(
      isForeignOrigin({ method: 'POST', origin: 'https://app.local', host: 'app.local:8180' }),
    ).toBe(true);
    expect(
      isForeignOrigin({ method: 'POST', origin: 'https://[::1]:8443', host: '[::1]:443' }),
    ).toBe(true);
    expect(
      isForeignOrigin({ method: 'POST', origin: 'https://malo.example', host: 'app.local:443' }),
    ).toBe(true);
  });

  it('allows the IPv6 loopback in both shapes', () => {
    expect(
      isForeignOrigin({ method: 'POST', origin: 'http://[::1]:8180', host: '[::1]:8180' }),
    ).toBe(false);
    expect(isForeignOrigin({ method: 'POST', origin: 'http://[::1]:8180', host: '[::1]' })).toBe(
      true,
    );
  });

  it('refuses a state-changing request from a foreign origin', () => {
    expect(
      isForeignOrigin({ method: 'POST', origin: 'http://malo.example', host: 'app.local:8180' }),
    ).toBe(true);
    expect(isForeignOrigin({ method: 'DELETE', origin: 'null', host: 'app.local:8180' })).toBe(
      true,
    );
  });

  it('treats a malformed origin as foreign instead of guessing', () => {
    expect(isForeignOrigin({ method: 'PUT', origin: 'app.local', host: 'app.local:8180' })).toBe(
      true,
    );
  });

  it('allows a request without Origin and one without Host', () => {
    expect(isForeignOrigin({ method: 'POST', host: 'app.local:8180' })).toBe(false);
    expect(isForeignOrigin({ method: 'POST', origin: 'http://app.local' })).toBe(false);
  });
});
