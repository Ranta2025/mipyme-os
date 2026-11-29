import { describe, expect, it } from 'vitest';
import { isForeignOrigin } from './origin-check';

/**
 * S5: a state-changing request from a foreign origin is refused. Browsers always
 * send `Origin` on POST/PUT/PATCH/DELETE, so a missing one comes from a
 * non-browser client that cannot be tricked into sending the cookie.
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

  it('allows the same host seen through the panel proxy, which strips the port from Host', () => {
    expect(
      isForeignOrigin({ method: 'POST', origin: 'http://app.local:8180', host: 'app.local' }),
    ).toBe(false);
  });

  it('allows the IPv6 loopback in both shapes', () => {
    expect(isForeignOrigin({ method: 'POST', origin: 'http://[::1]:8180', host: '[::1]' })).toBe(
      false,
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
