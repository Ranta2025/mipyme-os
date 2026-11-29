import { IDENTITY_ERROR_CODES, IDENTITY_ERROR_MESSAGES } from '@mipyme-os/contracts';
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
