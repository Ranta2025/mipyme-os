import { UnauthorizedException } from '@nestjs/common';
import type { HttpException } from '@nestjs/common';
import { IDENTITY_ERROR_CODES, IDENTITY_ERROR_MESSAGES } from '@mipyme-os/contracts';
import { ApiErrorException } from '../../../platform/http/api-error.exception';
import { describeStatus } from '../../../platform/http/error-envelope';

/**
 * Identity failures in their HTTP shape (S3, S5).
 *
 * The codes and the two messages that must not drift come from the contracts, so
 * the panel switches on the same values the API sends. The remaining two keep
 * the platform defaults — 401 for "no session" and 429 for "too many requests" —
 * exactly as the contract note says.
 */
export function invalidCredentials(): ApiErrorException {
  return new ApiErrorException(401, {
    code: IDENTITY_ERROR_CODES.invalidCredentials,
    message: IDENTITY_ERROR_MESSAGES.invalidCredentials,
  });
}

export function setupAlreadyCompleted(): ApiErrorException {
  return new ApiErrorException(409, {
    code: IDENTITY_ERROR_CODES.setupAlreadyCompleted,
    message: IDENTITY_ERROR_MESSAGES.setupAlreadyCompleted,
  });
}

export function foreignOrigin(): ApiErrorException {
  return new ApiErrorException(403, {
    code: IDENTITY_ERROR_CODES.foreignOrigin,
    message: IDENTITY_ERROR_MESSAGES.foreignOrigin,
  });
}

export function unauthenticated(): HttpException {
  return new UnauthorizedException();
}

export function throttled(): ApiErrorException {
  return new ApiErrorException(429, describeStatus(429));
}
