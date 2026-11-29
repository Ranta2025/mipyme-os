import { IDENTITY_VALIDATION_MESSAGES } from '@mipyme-os/contracts';

/**
 * Password policy of the first run (S2, S6).
 *
 * Only the owner is created in this block, but the rule is written once here so
 * user management reuses it. The maximum exists because a request must not be
 * able to make the hasher work on a megabyte of input; the password is never
 * trimmed, spaces inside it are part of it.
 */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 200;

/**
 * Fixed argon2id hash of a password nobody knows (S3).
 *
 * A login for a username that does not exist, and one for an inactive user, must
 * verify one password exactly like a real user does: skipping the ~100 ms of
 * argon2 would make the response time reveal which usernames exist, which is an
 * account-enumeration oracle. The preimage is irrelevant — only that the string
 * parses with the same OWASP parameters as a stored hash — and it is written as
 * a literal because it never has to be recomputed.
 */
export const DUMMY_PASSWORD_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$RUpm7gt7bUfTB0byfZgcKQ$efNhc6nVLKlgMkpzkPJBVmpG3A4IQultEZDkoqzL9Z0';

/** Spanish messages for a rejected password; empty when it is valid. */
export function passwordValidationIssues(password: string): readonly string[] {
  if (password.trim() === '') {
    return [IDENTITY_VALIDATION_MESSAGES.passwordRequired];
  }
  if (password.length < PASSWORD_MIN_LENGTH) {
    return [IDENTITY_VALIDATION_MESSAGES.passwordMinLength];
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return [IDENTITY_VALIDATION_MESSAGES.passwordTooLong];
  }
  return [];
}
