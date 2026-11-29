import { createHash, randomBytes } from 'node:crypto';
import type { SessionToken, SessionTokenProvider } from '../domain/ports/session-token.port';

/**
 * Opaque session tokens (S4, S6): 256 random bits in base64url, stored only as
 * their SHA-256 hash.
 *
 * A plain hash — not a password hash — is the right tool here: the token already
 * is high-entropy random data, so there is nothing to slow down; what matters is
 * that a copy of the table cannot be sent back as a cookie.
 */
const TOKEN_BYTES = 32;

export class CryptoSessionTokenProvider implements SessionTokenProvider {
  create(): SessionToken {
    const value = randomBytes(TOKEN_BYTES).toString('base64url');
    return { value, hash: this.hash(value) };
  }

  hash(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex');
  }
}
