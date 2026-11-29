import {
  IDENTITY_VALIDATION_MESSAGES,
  type FieldError,
  type IdentityField,
  type LoginRequest,
  type SetupRequest,
} from '@mipyme-os/contracts';
import { ApiErrorException } from '../../../platform/http/api-error.exception';
import { VALIDATION_ERROR } from '../../../platform/http/error-envelope';
import { passwordValidationIssues } from '../domain/password';
import { usernameForLogin, usernameValidationIssues } from '../domain/username';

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
    username: usernameForLogin(username),
    password,
  };
}

export function parseLoginRequest(body: unknown): LoginRequest {
  // Login never rejects the shape of the username: control characters are
  // dropped and the value is capped (S3), so an unknown username, an overlong one
  // and an existing one all keep the same 401 path and the audit row stays
  // bounded. A username with nothing left is missing, which is a body problem.
  const username = usernameForLogin(field(body, 'username'));
  const password = field(body, 'password');

  const issues: FieldIssue[] = [];
  if (username === '') {
    issues.push(...ofField('username', [IDENTITY_VALIDATION_MESSAGES.usernameRequired]));
  }
  if (password === '') {
    issues.push(...ofField('password', [IDENTITY_VALIDATION_MESSAGES.passwordRequired]));
  }
  reject(issues);

  // The password policy is not re-checked on login: an existing password that
  // no longer satisfies it must still be accepted, and the answer for a wrong
  // one is the same 401 as always (S3).
  return { username, password };
}
