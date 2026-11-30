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

/** Canonical form used for uniqueness, lookup and throttling. */
export function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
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
