import { UnauthorizedException } from '@nestjs/common';
import type { HttpException } from '@nestjs/common';
import {
  IDENTITY_ERROR_CODES,
  IDENTITY_ERROR_MESSAGES,
  IDENTITY_VALIDATION_MESSAGES,
  type FieldError,
  type IdentityField,
} from '@mipyme-os/contracts';
import { ApiErrorException } from '../../../platform/http/api-error.exception';
import { VALIDATION_ERROR, describeStatus } from '../../../platform/http/error-envelope';
import {
  BranchNameAlreadyTakenError,
  BranchNotFoundError,
  ForbiddenError,
  MainBranchUndeactivatableError,
  OwnPasswordViaManagerError,
  OwnerImmutableError,
  RoleNotAssignableError,
  SelfManagementError,
  UnauthenticatedError,
  UserNotFoundError,
  UsernameAlreadyTakenError,
} from '../domain/identity-errors';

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

/** 403 of the S11 matrix: signed in, but the role does not carry the capability. */
export function forbidden(): ApiErrorException {
  return new ApiErrorException(403, {
    code: IDENTITY_ERROR_CODES.forbidden,
    message: IDENTITY_ERROR_MESSAGES.forbidden,
  });
}

/** 403: the owner is only reachable for its own name and password (S11). */
export function ownerImmutable(): ApiErrorException {
  return new ApiErrorException(403, {
    code: IDENTITY_ERROR_CODES.forbidden,
    message: IDENTITY_ERROR_MESSAGES.ownerImmutable,
  });
}

/** 403: nobody changes its own role or deactivates itself (S11). */
export function selfManagement(): ApiErrorException {
  return new ApiErrorException(403, {
    code: IDENTITY_ERROR_CODES.forbidden,
    message: IDENTITY_ERROR_MESSAGES.selfManagement,
  });
}

/** 403: the own password has its own action (S21). */
export function ownPasswordViaManager(): ApiErrorException {
  return new ApiErrorException(403, {
    code: IDENTITY_ERROR_CODES.forbidden,
    message: IDENTITY_ERROR_MESSAGES.ownPasswordViaManager,
  });
}

/** 404: no such user inside the session's business (S12). */
export function userNotFound(): ApiErrorException {
  return new ApiErrorException(404, {
    code: IDENTITY_ERROR_CODES.notFound,
    message: IDENTITY_ERROR_MESSAGES.userNotFound,
  });
}

/** 409 next to the username field: taken ignoring case, also after deactivation (S21). */
export function usernameTaken(): ApiErrorException {
  return fieldError(
    409,
    IDENTITY_ERROR_CODES.usernameTaken,
    IDENTITY_ERROR_MESSAGES.usernameTaken,
    'username',
  );
}

/** 404: no such branch inside the session's business (S37). */
export function branchNotFound(): ApiErrorException {
  return new ApiErrorException(404, {
    code: IDENTITY_ERROR_CODES.branchNotFound,
    message: IDENTITY_ERROR_MESSAGES.branchNotFound,
  });
}

/** 409 next to the name field: the business already has that name ignoring case (S35). */
export function branchNameTaken(): ApiErrorException {
  return fieldError(
    409,
    IDENTITY_ERROR_CODES.branchNameTaken,
    IDENTITY_ERROR_MESSAGES.branchNameTaken,
    'name',
  );
}

/** 409: the main branch can never be deactivated (S35). */
export function mainBranchCannotBeDeactivated(): ApiErrorException {
  return new ApiErrorException(409, {
    code: IDENTITY_ERROR_CODES.mainBranchCannotBeDeactivated,
    message: IDENTITY_ERROR_MESSAGES.mainBranchCannotBeDeactivated,
  });
}

/** 400: the requested role is not assignable (`owner`, S11). */
export function roleNotAssignable(): ApiErrorException {
  return fieldError(
    400,
    IDENTITY_ERROR_CODES.validation,
    IDENTITY_VALIDATION_MESSAGES.roleNotAssignable,
    'role',
  );
}

/** 400 next to the current-password input: the proof did not match (S14). */
export function currentPasswordWrong(): ApiErrorException {
  return fieldError(
    400,
    IDENTITY_ERROR_CODES.validation,
    IDENTITY_ERROR_MESSAGES.currentPasswordWrong,
    'currentPassword',
  );
}

/**
 * A rejected body with one message, sent both as the flat `details` list it
 * always was and as `fieldErrors`, so the screen places it next to its input.
 */
export function invalidField(field: IdentityField, message: string): ApiErrorException {
  return new ApiErrorException(400, VALIDATION_ERROR, [message], [{ field, message }]);
}

function fieldError(
  status: number,
  code: string,
  message: string,
  field: IdentityField,
): ApiErrorException {
  const fieldErrors: readonly FieldError[] = [{ field, message }];
  return new ApiErrorException(status, { code, message }, [message], fieldErrors);
}

/**
 * Maps the domain failures of user management to their HTTP answers.
 *
 * A failure that is not one of these is a bug and travels untouched, so the
 * global filter turns it into the 500 envelope without leaking a password (S15).
 */
export function throwUserManagementError(error: unknown): never {
  if (error instanceof ForbiddenError) {
    throw forbidden();
  }
  if (error instanceof OwnerImmutableError) {
    throw ownerImmutable();
  }
  if (error instanceof SelfManagementError) {
    throw selfManagement();
  }
  if (error instanceof OwnPasswordViaManagerError) {
    throw ownPasswordViaManager();
  }
  if (error instanceof UserNotFoundError) {
    throw userNotFound();
  }
  if (error instanceof UsernameAlreadyTakenError) {
    throw usernameTaken();
  }
  if (error instanceof RoleNotAssignableError) {
    throw roleNotAssignable();
  }
  if (error instanceof UnauthenticatedError) {
    throw unauthenticated();
  }
  throw error;
}

/**
 * Maps the domain failures of the branch use cases to their HTTP answers.
 *
 * The two conflicts keep their own message and a field error on `name`, so the
 * screen can show the duplicate next to the input (S35). Anything else travels
 * untouched to the 500 envelope.
 */
export function throwBranchError(error: unknown): never {
  if (error instanceof BranchNotFoundError) {
    throw branchNotFound();
  }
  if (error instanceof BranchNameAlreadyTakenError) {
    throw branchNameTaken();
  }
  if (error instanceof MainBranchUndeactivatableError) {
    throw mainBranchCannotBeDeactivated();
  }
  if (error instanceof ForbiddenError) {
    throw forbidden();
  }
  if (error instanceof UnauthenticatedError) {
    throw unauthenticated();
  }
  throw error;
}

/** Maps the failures of the audit read to their HTTP answers (S40, S41). */
export function throwAuditError(error: unknown): never {
  if (error instanceof ForbiddenError) {
    throw forbidden();
  }
  if (error instanceof UnauthenticatedError) {
    throw unauthenticated();
  }
  throw error;
}

/**
 * Maps the failures of the backup status read to their HTTP answers (S51).
 *
 * A missing or invalid status file is not one of them: the use case answers a
 * state for it, so the only failures reachable here are "no session" and "no
 * capability" — exactly the two the guard already answers for every route.
 */
export function throwBackupStatusError(error: unknown): never {
  if (error instanceof ForbiddenError) {
    throw forbidden();
  }
  if (error instanceof UnauthenticatedError) {
    throw unauthenticated();
  }
  throw error;
}
