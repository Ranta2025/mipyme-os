/**
 * Password hashing port (S6).
 *
 * The domain says "hash this" and "verify this"; the adapter owns the algorithm,
 * the parameters and the encoded string, so no layer above sees an Argon2 API
 * and a test can replace it without a 19 MiB hash per case.
 */
export const PASSWORD_HASHER = Symbol('PasswordHasher');

export interface PasswordHasherOptions {
  /** Memory cost in KiB; defaults to the OWASP value of the adapter. */
  readonly memoryKib?: number;
  readonly passes?: number;
  readonly parallelism?: number;
}

export interface PasswordHasher {
  /** A self-describing hash (algorithm, parameters and salt included). */
  hash(password: string, options?: PasswordHasherOptions): Promise<string>;
  /** True only for the password the hash was made from. Never throws on a bad hash. */
  verify(passwordHash: string, password: string): Promise<boolean>;
}
