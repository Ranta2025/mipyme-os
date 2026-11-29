import { describe, expect, it } from 'vitest';
import { CryptoSessionTokenProvider } from './crypto-session-token';

/**
 * S4: the browser gets an opaque 256-bit random token, and the database only
 * ever sees its SHA-256 hash (S6).
 */
describe('CryptoSessionTokenProvider', () => {
  const provider = new CryptoSessionTokenProvider();

  it('creates a 256-bit token and the sha256 hash that is all the database stores', () => {
    const token = provider.create();

    // 32 random bytes in base64url: 43 characters, no padding.
    expect(token.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(token.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(token.hash).not.toContain(token.value);
  });

  it('hashes a presented token back to the stored hash', () => {
    const token = provider.create();

    expect(provider.hash(token.value)).toBe(token.hash);
  });

  it('never repeats a token', () => {
    const values = new Set(Array.from({ length: 200 }, () => provider.create().value));

    expect(values.size).toBe(200);
  });

  it('hashes different tokens to different hashes', () => {
    const first = provider.create();
    const second = provider.create();

    expect(provider.hash(first.value)).not.toBe(provider.hash(second.value));
  });
});
