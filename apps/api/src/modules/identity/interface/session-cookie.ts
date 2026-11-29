/**
 * The session cookie (S4).
 *
 * `HttpOnly` keeps the token away from JavaScript, `SameSite=Lax` stops another
 * site from making the browser send it on a state-changing request, `Path=/`
 * keeps it on the panel and the API behind the same origin, and `Secure` is
 * configuration: the online demo is HTTPS, a local install on the LAN is plain
 * HTTP and a `Secure` cookie there would never come back.
 *
 * The serialization is written here instead of using `cookie-parser` so the exact
 * attribute list is testable and no dependency is added for six lines.
 */
export const SESSION_COOKIE_SETTINGS = Symbol('SessionCookieSettings');

export interface SessionCookieSettings {
  readonly name: string;
  readonly secure: boolean;
  /** At most the absolute lifetime of the session; the server expires it anyway. */
  readonly maxAgeSeconds: number;
}

function attributes(settings: SessionCookieSettings, maxAgeSeconds: number): string {
  const parts = [`Path=/`, 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSeconds}`];
  if (settings.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function serializeSessionCookie(settings: SessionCookieSettings, token: string): string {
  return `${settings.name}=${token}; ${attributes(settings, settings.maxAgeSeconds)}`;
}

/** Same attributes with an empty value, so the browser drops the cookie. */
export function clearSessionCookie(settings: SessionCookieSettings): string {
  return `${settings.name}=; ${attributes(settings, 0)}`;
}

/** The token of the session cookie, or `undefined` when it is absent or empty. */
export function readSessionCookie(header: string | undefined, name: string): string | undefined {
  if (header === undefined) {
    return undefined;
  }
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) {
      continue;
    }
    if (part.slice(0, separator).trim() !== name) {
      continue;
    }
    const value = part.slice(separator + 1).trim();
    return value === '' ? undefined : value;
  }
  return undefined;
}
