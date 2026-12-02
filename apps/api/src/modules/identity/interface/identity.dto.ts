import {
  IDENTITY_VALIDATION_MESSAGES,
  type ChangeOwnPasswordRequest,
  type CreateBranchRequest,
  type CreateUserRequest,
  type FieldError,
  type IdentityField,
  type LoginRequest,
  type ResetUserPasswordRequest,
  type SetupRequest,
  type UpdateBranchRequest,
  type UpdateUserRequest,
  type UserRole,
} from '@mipyme-os/contracts';
import { ApiErrorException } from '../../../platform/http/api-error.exception';
import { VALIDATION_ERROR } from '../../../platform/http/error-envelope';
import {
  passwordValidationIssues,
  type PasswordValidationMessages,
} from '../domain/password';
import { IDENTITY_ROLES, isAssignableRole } from '../domain/permissions';
import {
  branchAddressValidationIssues,
  branchNameValidationIssues,
  branchPhoneValidationIssues,
  normalizeBranchName,
  normalizeOptionalBranchText,
} from '../domain/branch';
import { normalizeUsername, usernameValidationIssues } from '../domain/username';

/**
 * Request bodies of the identity endpoints (S2, S3).
 *
 * The validation is plain TypeScript instead of `class-validator` so no
 * dependency is added for four fields. Every problem carries the field it
 * belongs to: the envelope sends the messages in `details` (what it always sent)
 * and again in `fieldErrors`, so the screen shows each one next to its input
 * without parsing text. The messages themselves are the contract's constants,
 * and each one is listed in `IDENTITY_VALIDATION_FIELD_BY_MESSAGE`.
 *
 * Nothing here reads a business or a user identifier: the business and the user
 * of a session come from the session itself (S5).
 */
const BUSINESS_NAME_MAX_LENGTH = 120;
const OWNER_FULL_NAME_MAX_LENGTH = 120;
const FULL_NAME_MAX_LENGTH = 120;

/** The own-password body says "the new password" instead of "the password" (S30). */
const NEW_PASSWORD_MESSAGES: PasswordValidationMessages = {
  required: IDENTITY_VALIDATION_MESSAGES.newPasswordRequired,
  minLength: IDENTITY_VALIDATION_MESSAGES.newPasswordMinLength,
  tooLong: IDENTITY_VALIDATION_MESSAGES.newPasswordTooLong,
};

/**
 * Control characters, NUL first: PostgreSQL's `text` cannot store `\u0000` and
 * the driver rejects the whole insert, which would turn a malformed name into a
 * 500 and leave nothing behind. A name is free text, but not that free.
 */
const CONTROL_CHARACTERS = /\p{Cc}/u;

interface FieldIssue {
  readonly field: IdentityField;
  readonly message: string;
}

function field(body: unknown, name: string): string {
  if (typeof body !== 'object' || body === null) {
    return '';
  }
  const value = (body as Record<string, unknown>)[name];
  return typeof value === 'string' ? value : '';
}

function ofField(field: IdentityField, messages: readonly string[]): readonly FieldIssue[] {
  return messages.map((message) => ({ field, message }));
}

function reject(issues: readonly FieldIssue[]): void {
  if (issues.length === 0) {
    return;
  }
  const fieldErrors: readonly FieldError[] = issues.map((issue) => ({
    field: issue.field,
    message: issue.message,
  }));
  throw new ApiErrorException(
    400,
    VALIDATION_ERROR,
    issues.map((issue) => issue.message),
    fieldErrors,
  );
}

export function parseSetupRequest(body: unknown): SetupRequest {
  const businessName = field(body, 'businessName').trim();
  const ownerFullName = field(body, 'ownerFullName').trim();
  const username = field(body, 'username').trim();
  const password = field(body, 'password');

  const issues: FieldIssue[] = [];
  if (businessName === '') {
    issues.push(...ofField('businessName', [IDENTITY_VALIDATION_MESSAGES.businessNameRequired]));
  } else if (businessName.length > BUSINESS_NAME_MAX_LENGTH) {
    issues.push(...ofField('businessName', [IDENTITY_VALIDATION_MESSAGES.businessNameTooLong]));
  } else if (CONTROL_CHARACTERS.test(businessName)) {
    issues.push(...ofField('businessName', [IDENTITY_VALIDATION_MESSAGES.businessNameInvalid]));
  }
  if (ownerFullName === '') {
    issues.push(...ofField('ownerFullName', [IDENTITY_VALIDATION_MESSAGES.ownerFullNameRequired]));
  } else if (ownerFullName.length > OWNER_FULL_NAME_MAX_LENGTH) {
    issues.push(...ofField('ownerFullName', [IDENTITY_VALIDATION_MESSAGES.ownerFullNameTooLong]));
  } else if (CONTROL_CHARACTERS.test(ownerFullName)) {
    issues.push(...ofField('ownerFullName', [IDENTITY_VALIDATION_MESSAGES.ownerFullNameInvalid]));
  }
  issues.push(...ofField('username', usernameValidationIssues(username)));
  issues.push(...ofField('password', passwordValidationIssues(password)));
  reject(issues);

  return {
    businessName,
    ownerFullName,
    // Stored and compared in its canonical form; uniqueness ignores case (S3).
    username: normalizeUsername(username),
    password,
  };
}

export function parseLoginRequest(body: unknown): LoginRequest {
  const rawUsername = field(body, 'username');
  const password = field(body, 'password');

  const issues: FieldIssue[] = [];
  // Login applies the same username rule as setup and user creation (S25):
  // input past the limit is refused instead of cut, and a control character is
  // refused instead of dropped. The answer therefore depends only on the shape of
  // the input — an existing user, an unknown one and a wrong password still share
  // the same 401 (S3) — and nothing unbounded reaches the trail the throttle
  // counts (S6, S7).
  issues.push(...ofField('username', usernameValidationIssues(rawUsername)));
  if (password === '') {
    issues.push(...ofField('password', [IDENTITY_VALIDATION_MESSAGES.passwordRequired]));
  }
  reject(issues);

  // The password policy is not re-checked on login: an existing password that
  // no longer satisfies it must still be accepted, and the answer for a wrong
  // one is the same 401 as always (S3).
  return { username: normalizeUsername(rawUsername), password };
}

function fullNameIssues(value: string): readonly string[] {
  if (value === '') {
    return [IDENTITY_VALIDATION_MESSAGES.fullNameRequired];
  }
  if (value.length > FULL_NAME_MAX_LENGTH) {
    return [IDENTITY_VALIDATION_MESSAGES.fullNameTooLong];
  }
  if (CONTROL_CHARACTERS.test(value)) {
    return [IDENTITY_VALIDATION_MESSAGES.fullNameInvalid];
  }
  return [];
}

/** The role of a create body: `owner` is setup-only (S11). */
function createdRoleIssues(value: string): readonly string[] {
  if (value === '') {
    return [IDENTITY_VALIDATION_MESSAGES.roleRequired];
  }
  if (!(IDENTITY_ROLES as readonly string[]).includes(value)) {
    return [IDENTITY_VALIDATION_MESSAGES.roleInvalid];
  }
  if (!isAssignableRole(value)) {
    return [IDENTITY_VALIDATION_MESSAGES.roleNotAssignable];
  }
  return [];
}

/** The role of an edit body: `owner` is accepted only as the unchanged own row. */
function editedRoleIssues(value: string): readonly string[] {
  if (value === '') {
    return [IDENTITY_VALIDATION_MESSAGES.roleRequired];
  }
  if (!(IDENTITY_ROLES as readonly string[]).includes(value)) {
    return [IDENTITY_VALIDATION_MESSAGES.roleInvalid];
  }
  return [];
}

/** Body of `POST /users`: full name, username, role and initial password (S10, S15). */
export function parseCreateUserRequest(body: unknown): CreateUserRequest {
  const fullName = field(body, 'fullName').trim();
  const username = field(body, 'username').trim();
  const role = field(body, 'role').trim();
  const password = field(body, 'password');

  const issues: FieldIssue[] = [];
  issues.push(...ofField('fullName', fullNameIssues(fullName)));
  issues.push(...ofField('username', usernameValidationIssues(username)));
  issues.push(...ofField('role', createdRoleIssues(role)));
  issues.push(...ofField('password', passwordValidationIssues(password)));
  reject(issues);

  return {
    fullName,
    username: normalizeUsername(username),
    role: role as UserRole,
    password,
  };
}

/** Body of `PATCH /users/:id`: full name and role, both required (S10). */
export function parseUpdateUserRequest(body: unknown): UpdateUserRequest {
  const fullName = field(body, 'fullName').trim();
  const role = field(body, 'role').trim();

  const issues: FieldIssue[] = [];
  issues.push(...ofField('fullName', fullNameIssues(fullName)));
  issues.push(...ofField('role', editedRoleIssues(role)));
  reject(issues);

  return { fullName, role: role as UserRole };
}

/** Body of `POST /users/:id/password`: only the new password (S15). */
export function parseResetUserPasswordRequest(body: unknown): ResetUserPasswordRequest {
  const password = field(body, 'password');
  reject(ofField('password', passwordValidationIssues(password)));
  return { password };
}

/** Body of `POST /auth/password`: current and new password (S14, S30). */
export function parseChangeOwnPasswordRequest(body: unknown): ChangeOwnPasswordRequest {
  const currentPassword = field(body, 'currentPassword');
  const newPassword = field(body, 'newPassword');

  const issues: FieldIssue[] = [];
  if (currentPassword === '') {
    issues.push(...ofField('currentPassword', [IDENTITY_VALIDATION_MESSAGES.currentPasswordRequired]));
  }
  // The rule of creation and manager reset, single-sourced in `domain/password.ts`,
  // with the wording of this field: the panel shows it next to the new password
  // (S30).
  issues.push(
    ...ofField('newPassword', passwordValidationIssues(newPassword, NEW_PASSWORD_MESSAGES)),
  );
  reject(issues);

  return { currentPassword, newPassword };
}

/**
 * Body of `POST /branches` and `PATCH /branches/:id` (S35, S37): the name is
 * required and trimmed, and a blank address or phone is stored as `null`, not as
 * an empty string. The rules and the Spanish messages live in `domain/branch.ts`,
 * the same ones the database checks enforce.
 */
function parseBranchBody(body: unknown): UpdateBranchRequest {
  const name = field(body, 'name');
  const address = field(body, 'address');
  const phone = field(body, 'phone');

  const issues: FieldIssue[] = [];
  issues.push(...ofField('name', branchNameValidationIssues(name)));
  issues.push(...ofField('address', branchAddressValidationIssues(address)));
  issues.push(...ofField('phone', branchPhoneValidationIssues(phone)));
  reject(issues);

  return {
    name: normalizeBranchName(name),
    address: normalizeOptionalBranchText(address),
    phone: normalizeOptionalBranchText(phone),
  };
}

export function parseCreateBranchRequest(body: unknown): CreateBranchRequest {
  return parseBranchBody(body);
}

export function parseUpdateBranchRequest(body: unknown): UpdateBranchRequest {
  return parseBranchBody(body);
}
