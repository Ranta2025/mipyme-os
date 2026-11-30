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

/**
 * Wording of the password rule: the own-password body talks about the *new*
 * password, and creation and manager reset about "the password". The rule (the
 * lengths, the order of the checks) lives once below; only the text changes.
 */
export interface PasswordValidationMessages {
  readonly required: string;
  readonly minLength: string;
  readonly tooLong: string;
}

const PASSWORD_MESSAGES: PasswordValidationMessages = {
  required: IDENTITY_VALIDATION_MESSAGES.passwordRequired,
  minLength: IDENTITY_VALIDATION_MESSAGES.passwordMinLength,
  tooLong: IDENTITY_VALIDATION_MESSAGES.passwordTooLong,
};

/** Spanish messages for a rejected password; empty when it is valid. */
export function passwordValidationIssues(
  password: string,
  messages: PasswordValidationMessages = PASSWORD_MESSAGES,
): readonly string[] {
  if (password.trim() === '') {
    return [messages.required];
  }
  if (password.length < PASSWORD_MIN_LENGTH) {
    return [messages.minLength];
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return [messages.tooLong];
  }
  return [];
}
