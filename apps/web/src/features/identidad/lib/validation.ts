import {
  IDENTITY_VALIDATION_MESSAGES,
  type AssignableUserRole,
  type UserRole,
} from '@mipyme-os/contracts';

/**
 * Client-side shape validation of the identity forms.
 *
 * Only what the panel can decide here: a field is empty. Password policy,
 * username uniqueness and the rest belong to the API, whose envelope message
 * and `details` are shown next to the form when it rejects a payload.
 */
export interface SetupValues {
  readonly businessName: string;
  readonly ownerFullName: string;
  readonly username: string;
  readonly password: string;
}

export interface LoginValues {
  readonly username: string;
  readonly password: string;
}

export type FieldErrors<T> = Partial<Record<keyof T, string>>;

export const SETUP_FIELD_MESSAGES = {
  businessName: 'Escribe el nombre de la empresa.',
  ownerFullName: 'Escribe el nombre completo del propietario.',
  username: 'Escribe un nombre de usuario.',
  password: 'Escribe una contraseña.',
} as const;

export const LOGIN_FIELD_MESSAGES = {
  username: 'Escribe tu nombre de usuario.',
  password: 'Escribe tu contraseña.',
} as const;

function isBlank(value: string): boolean {
  return value.trim() === '';
}

export function validateSetup(values: SetupValues): FieldErrors<SetupValues> {
  const errors: FieldErrors<SetupValues> = {};
  if (isBlank(values.businessName)) {
    errors.businessName = SETUP_FIELD_MESSAGES.businessName;
  }
  if (isBlank(values.ownerFullName)) {
    errors.ownerFullName = SETUP_FIELD_MESSAGES.ownerFullName;
  }
  if (isBlank(values.username)) {
    errors.username = SETUP_FIELD_MESSAGES.username;
  }
  if (isBlank(values.password)) {
    errors.password = SETUP_FIELD_MESSAGES.password;
  }
  return errors;
}

export function validateLogin(values: LoginValues): FieldErrors<LoginValues> {
  const errors: FieldErrors<LoginValues> = {};
  if (isBlank(values.username)) {
    errors.username = LOGIN_FIELD_MESSAGES.username;
  }
  if (isBlank(values.password)) {
    errors.password = LOGIN_FIELD_MESSAGES.password;
  }
  return errors;
}

/**
 * User-management and own-password forms (S10, S14, S17).
 *
 * These reuse the contract messages the API answers with, so the message next
 * to a field cannot differ from the one a rejected payload would bring.
 */
export interface CreateUserValues {
  readonly fullName: string;
  readonly username: string;
  /** Empty until the manager chooses one; the page offers the allowed roles. */
  readonly role: string;
  readonly password: string;
}

export interface EditUserValues {
  readonly fullName: string;
  readonly role: string;
}

export interface OwnPasswordValues {
  readonly currentPassword: string;
  readonly newPassword: string;
}

/** Whether `value` is one of the roles `roles`, narrowing it for a request body. */
export function isAssignableRole(
  value: string,
  roles: readonly AssignableUserRole[],
): value is AssignableUserRole {
  return (roles as readonly string[]).includes(value);
}

function roleError(value: string, roles: readonly AssignableUserRole[]): string | undefined {
  if (value.trim() === '') {
    return IDENTITY_VALIDATION_MESSAGES.roleRequired;
  }
  return isAssignableRole(value, roles)
    ? undefined
    : IDENTITY_VALIDATION_MESSAGES.roleNotAssignable;
}

export function validateCreateUser(
  values: CreateUserValues,
  roles: readonly AssignableUserRole[],
): FieldErrors<CreateUserValues> {
  const errors: FieldErrors<CreateUserValues> = {};
  if (isBlank(values.fullName)) {
    errors.fullName = IDENTITY_VALIDATION_MESSAGES.fullNameRequired;
  }
  if (isBlank(values.username)) {
    errors.username = IDENTITY_VALIDATION_MESSAGES.usernameRequired;
  }
  const role = roleError(values.role, roles);
  if (role !== undefined) {
    errors.role = role;
  }
  if (isBlank(values.password)) {
    errors.password = IDENTITY_VALIDATION_MESSAGES.passwordRequired;
  }
  return errors;
}

/**
 * `currentRole` is the role the edited user already has: keeping it is always
 * valid, even for `owner`, which is exactly what the owner does when it saves
 * its own full name (S11). Assigning it is still checked against `roles`.
 */
export function validateEditUser(
  values: EditUserValues,
  roles: readonly AssignableUserRole[],
  currentRole?: UserRole,
): FieldErrors<EditUserValues> {
  const errors: FieldErrors<EditUserValues> = {};
  if (isBlank(values.fullName)) {
    errors.fullName = IDENTITY_VALIDATION_MESSAGES.fullNameRequired;
  }
  const role = values.role === currentRole ? undefined : roleError(values.role, roles);
  if (role !== undefined) {
    errors.role = role;
  }
  return errors;
}

export function validateOwnPassword(values: OwnPasswordValues): FieldErrors<OwnPasswordValues> {
  const errors: FieldErrors<OwnPasswordValues> = {};
  if (isBlank(values.currentPassword)) {
    errors.currentPassword = IDENTITY_VALIDATION_MESSAGES.currentPasswordRequired;
  }
  if (isBlank(values.newPassword)) {
    errors.newPassword = IDENTITY_VALIDATION_MESSAGES.newPasswordRequired;
  }
  return errors;
}

export function validateResetPassword(password: string): string | undefined {
  return isBlank(password) ? IDENTITY_VALIDATION_MESSAGES.passwordRequired : undefined;
}

/** The branch form of S39: the three editable fields, all sent as strings. */
export interface BranchValues {
  readonly name: string;
  readonly address: string;
  readonly phone: string;
}

/**
 * Only what the panel can decide on its own: a branch needs a name (S35). The
 * length and shape rules belong to the API, whose message lands next to the
 * same input.
 */
export function validateBranch(values: BranchValues): FieldErrors<BranchValues> {
  const errors: FieldErrors<BranchValues> = {};
  if (isBlank(values.name)) {
    errors.name = IDENTITY_VALIDATION_MESSAGES.branchNameRequired;
  }
  return errors;
}

/**
 * An optional branch field: the contract stores a blank address or phone as
 * `null`, never as an empty string (S35).
 */
export function optionalText(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}
