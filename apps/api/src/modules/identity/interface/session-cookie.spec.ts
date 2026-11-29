import { describe, expect, it } from 'vitest';
import { clearSessionCookie, readSessionCookie, serializeSessionCookie } from './session-cookie';

/**
 * S4: the session token travels only inside an HttpOnly, SameSite=Lax cookie; the
 * `Secure` flag is configuration, because the online demo is HTTPS and a local
 * install is plain HTTP.
 */
describe('session cookie (S4)', () => {
  const settings = { name: 'mipyme_session', secure: false, maxAgeSeconds: 43_200 };

  it('serializes the token with HttpOnly, SameSite=Lax, Path=/ and the absolute TTL', () => {
    expect(serializeSessionCookie(settings, 'token-opaco')).toBe(
      'mipyme_session=token-opaco; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200',
    );
  });

  it('adds Secure only when the install is served over HTTPS', () => {
    expect(serializeSessionCookie({ ...settings, secure: true }, 'token-opaco')).toBe(
      'mipyme_session=token-opaco; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200; Secure',
    );
  });

  it('reads the token back from the cookie header and ignores the other cookies', () => {
    const header = 'tema=oscuro; mipyme_session=token-opaco; otra=1';

    expect(readSessionCookie(header, 'mipyme_session')).toBe('token-opaco');
  });

  it('returns undefined when the cookie is absent or the header is missing', () => {
    expect(readSessionCookie(undefined, 'mipyme_session')).toBeUndefined();
    expect(readSessionCookie('tema=oscuro', 'mipyme_session')).toBeUndefined();
    expect(readSessionCookie('mipyme_session=', 'mipyme_session')).toBeUndefined();
  });

  it('clears the cookie keeping the same attributes', () => {
    expect(clearSessionCookie(settings)).toBe(
      'mipyme_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
    );
    expect(clearSessionCookie({ ...settings, secure: true })).toBe(
      'mipyme_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure',
    );
  });
});
