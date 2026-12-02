import {
  IDENTITY_ERROR_CODES,
  IDENTITY_ERROR_MESSAGES,
  IDENTITY_VALIDATION_FIELD_BY_MESSAGE,
  type IdentityField,
} from '@mipyme-os/contracts';
import type { ApiFailure } from '../../../shared/api/api-result';
import { THROTTLED_MESSAGE, UNEXPECTED_MESSAGE, UNREACHABLE_MESSAGE } from './copy';

/**
 * Spanish message for a failed login.
 *
 * A 401 always shows the single contract message: a wrong user, a wrong
 * password and an inactive user must not be described apart (S3), and the
 * envelope message of that status is ignored on purpose.
 */
export function loginErrorMessage(failure: ApiFailure): string {
  if (failure.kind === 'unreachable') {
    return UNREACHABLE_MESSAGE;
  }
  if (failure.kind === 'unexpected') {
    return UNEXPECTED_MESSAGE;
  }
  if (failure.code === IDENTITY_ERROR_CODES.throttled) {
    return THROTTLED_MESSAGE;
  }
  if (failure.code === IDENTITY_ERROR_CODES.invalidCredentials) {
    return IDENTITY_ERROR_MESSAGES.invalidCredentials;
  }
  return failure.message.trim() === '' ? UNEXPECTED_MESSAGE : failure.message;
}

/** Spanish message for a failed first-run setup. */
export function setupErrorMessage(failure: ApiFailure): string {
  if (failure.kind === 'unreachable') {
    return UNREACHABLE_MESSAGE;
  }
  if (failure.kind === 'unexpected') {
    return UNEXPECTED_MESSAGE;
  }
  if (failure.code === IDENTITY_ERROR_CODES.setupAlreadyCompleted) {
    return IDENTITY_ERROR_MESSAGES.setupAlreadyCompleted;
  }
  if (failure.code === IDENTITY_ERROR_CODES.throttled) {
    return THROTTLED_MESSAGE;
  }
  return failure.message.trim() === '' ? UNEXPECTED_MESSAGE : failure.message;
}

/** Every body field the setup and login forms own, taken from the contract. */
const IDENTITY_FIELDS: ReadonlySet<string> = new Set(
  Object.values(IDENTITY_VALIDATION_FIELD_BY_MESSAGE),
);

function isIdentityField(value: string): value is IdentityField {
  return IDENTITY_FIELDS.has(value);
}

/**
 * A rejected payload, split by where each message belongs on the screen: next
 * to the input the server named, or under the form when it names none.
 */
export interface ServerFieldErrors {
  /** Messages to render under their own input. */
  readonly fields: Partial<Record<IdentityField, string>>;
  /** Messages with no field of their own; the form lists them as before. */
  readonly others: readonly string[];
}

/**
 * Places the validation messages of a failed call next to their field (S8).
 *
 * The server names the field of each message, so its `fieldErrors` win; a
 * message it only sent as a bare `details` string still finds its field through
 * `IDENTITY_VALIDATION_FIELD_BY_MESSAGE`, matched exactly (that table is the one
 * place that says which input owns which message). A message outside the table,
 * or one that names a field these forms do not have, stays in the form-level
 * list rather than disappearing or crashing.
 */
export function splitServerFieldErrors(failure: ApiFailure): ServerFieldErrors {
  const fields: Partial<Record<IdentityField, string>> = {};
  const others: string[] = [];
  if (failure.kind !== 'http') {
    return { fields, others };
  }

  // The first message for a field wins, so `fieldErrors` take precedence over the
  // bare `details` the same envelope repeats.
  const place = (field: IdentityField, message: string): void => {
    if (fields[field] === undefined) {
      fields[field] = message;
    }
  };
  const keep = (message: string): void => {
    if (!others.includes(message)) {
      others.push(message);
    }
  };

  for (const { field, message } of failure.fieldErrors ?? []) {
    if (isIdentityField(field)) {
      place(field, message);
    } else {
      keep(message);
    }
  }
  for (const detail of failure.details) {
    const field: IdentityField | undefined = IDENTITY_VALIDATION_FIELD_BY_MESSAGE[detail];
    if (field === undefined) {
      keep(detail);
    } else {
      place(field, detail);
    }
  }

  return { fields, others };
}

/**
 * Spanish message for a failed user-management or own-password call (S10-S15).
 *
 * The envelope already carries the contract wording (taken username, forbidden,
 * owner immutable, wrong current password…), so it is shown as it is; only the
 * two cases the API cannot answer are replaced: an unreachable API and a body
 * the panel cannot use.
 */
export function managementErrorMessage(failure: ApiFailure): string {
  if (failure.kind === 'unreachable') {
    return UNREACHABLE_MESSAGE;
  }
  if (failure.kind === 'unexpected') {
    return UNEXPECTED_MESSAGE;
  }
  if (failure.code === IDENTITY_ERROR_CODES.throttled) {
    return THROTTLED_MESSAGE;
  }
  return failure.message.trim() === '' ? UNEXPECTED_MESSAGE : failure.message;
}

/**
 * `true` when a change got no readable answer (S32): the connection was lost,
 * the request timed out, or the body could not be read. The API may already
 * have applied it, so the screen must not call it a failure.
 */
export function isUnknownChangeOutcome(failure: ApiFailure): boolean {
  return failure.kind === 'unreachable' || failure.kind === 'unexpected';
}

/**
 * The same case for a password change: a retry would consume the new password
 * again, so the screen says the change may already be applied and how to check.
 */
export function isUnknownPasswordChangeOutcome(failure: ApiFailure): boolean {
  return isUnknownChangeOutcome(failure);
}

/**
 * The most specific Spanish message of a failure that has no field to sit next
 * to: the named field messages, or the envelope message when there are none.
 */
export function failureMessage(failure: ApiFailure): string {
  const split = managementFieldErrors(failure);
  const messages = [...Object.values(split.fields), ...split.others].filter(
    (message): message is string => message !== undefined,
  );
  return messages.length > 0 ? messages.join(' ') : managementErrorMessage(failure);
}

/**
 * Field errors of a user-management call, with the one code that names its
 * field but may arrive without `details`: a taken username is a 409, and S21
 * wants it next to the username input.
 */
export function managementFieldErrors(failure: ApiFailure): ServerFieldErrors {
  const split = splitServerFieldErrors(failure);
  if (failure.kind === 'http' && failure.code === IDENTITY_ERROR_CODES.usernameTaken) {
    return {
      fields: {
        ...split.fields,
        username: split.fields.username ?? IDENTITY_ERROR_MESSAGES.usernameTaken,
      },
      others: split.others,
    };
  }
  return split;
}

/**
 * Field errors of a branch call (S35). A duplicate branch name is a 409 and
 * belongs next to the name input, exactly like a taken username; the rest of
 * the messages arrive named by the server or by
 * `IDENTITY_VALIDATION_FIELD_BY_MESSAGE`.
 */
export function branchFieldErrors(failure: ApiFailure): ServerFieldErrors {
  const split = splitServerFieldErrors(failure);
  if (failure.kind === 'http' && failure.code === IDENTITY_ERROR_CODES.branchNameTaken) {
    return {
      fields: {
        ...split.fields,
        name: split.fields.name ?? IDENTITY_ERROR_MESSAGES.branchNameTaken,
      },
      others: split.others,
    };
  }
  return split;
}
