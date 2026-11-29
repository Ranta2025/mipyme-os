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

/** Spanish messages for a rejected password; empty when it is valid. */
export function passwordValidationIssues(password: string): readonly string[] {
  if (password.trim() === '') {
    return ['La contraseña es obligatoria.'];
  }
  if (password.length < PASSWORD_MIN_LENGTH) {
    return [`La contraseña debe tener al menos ${PASSWORD_MIN_LENGTH} caracteres.`];
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return [`La contraseña no puede superar los ${PASSWORD_MAX_LENGTH} caracteres.`];
  }
  return [];
}
