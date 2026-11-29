/**
 * Session token port (S4, S6).
 *
 * The token is opaque and random; the database only ever stores its hash, so a
 * leaked table cannot be replayed as a cookie. Two operations are enough: mint a
 * token with its hash, and hash a token that arrives in a cookie.
 */
export const SESSION_TOKEN_PROVIDER = Symbol('SessionTokenProvider');

export interface SessionToken {
  /** What the browser receives, once. */
  readonly value: string;
  /** What the database stores: the hash of `value`. */
  readonly hash: string;
}

export interface SessionTokenProvider {
  create(): SessionToken;
  hash(value: string): string;
}
