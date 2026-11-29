import { IDENTITY_VALIDATION_MESSAGES } from '@mipyme-os/contracts';

/**
 * Usernames are unique ignoring case (S3), so every comparison — uniqueness,
 * login, audit, throttle — goes through `normalizeUsername`.
 *
 * The allowed characters are the ones a cashier can type on a LAN install
 * without a keyboard layout surprise; the username is not an email because the
 * people using the system may not have one.
 */
export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 40;

const USERNAME_PATTERN = /^[\p{L}\p{N}._-]+$/u;
/**
 * Control characters, NUL first: PostgreSQL's `text` cannot store `\u0000`, so a
 * username that carried one would make the audit insert fail and turn a wrong
 * password into a 500.
 */
const CONTROL_CHARACTERS = /\p{Cc}/gu;

/** Canonical form used for uniqueness, lookup and throttling. */
export function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

/**
 * The normalized username a login attempt is looked up, throttled and audited
 * with (S3).
 *
 * Unlike setup, login never rejects the shape of the username: it drops the
 * control characters and caps the value at `USERNAME_MAX_LENGTH`, so an unknown
 * user, an overlong one and a real one all take the same `401` path while the
 * audit row — the throttle reads the same rows — keeps a bounded value and no
 * request can write unbounded text into the trail (S6, S7).
 */
export function usernameForLogin(username: string): string {
  return normalizeUsername(username.replace(CONTROL_CHARACTERS, '')).slice(0, USERNAME_MAX_LENGTH);
}

/** Spanish messages for a rejected username; empty when it is valid. */
export function usernameValidationIssues(username: string): readonly string[] {
  const value = username.trim();
  if (value === '') {
    return [IDENTITY_VALIDATION_MESSAGES.usernameRequired];
  }
  if (value.length < USERNAME_MIN_LENGTH || value.length > USERNAME_MAX_LENGTH) {
    return [IDENTITY_VALIDATION_MESSAGES.usernameLength];
  }
  if (!USERNAME_PATTERN.test(value)) {
    return [IDENTITY_VALIDATION_MESSAGES.usernameInvalid];
  }
  return [];
}
