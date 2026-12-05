import { UnauthorizedException } from '@nestjs/common';
import {
  INVENTORY_ERROR_CODES,
  INVENTORY_ERROR_MESSAGES,
  INVENTORY_VALIDATION_FIELD_BY_MESSAGE,
  type FieldError,
} from '@mipyme-os/contracts';
import { ApiErrorException } from '../../../platform/http/api-error.exception';
import { VALIDATION_ERROR, describeStatus } from '../../../platform/http/error-envelope';
import {
  CostNotAllowedError,
  DefaultWarehouseCannotBeDeactivatedError,
  DocumentAlreadyReversedError,
  DocumentNotPostedError,
  DuplicateDocumentLineError,
  DuplicateWarehouseNameError,
  EmptyDocumentError,
  InactiveWarehouseCannotBeDefaultError,
  InsufficientStockError,
  InvalidCurrencyError,
  InvalidQuantityError,
  InventoryForbiddenError,
  InventoryUnauthenticatedError,
  InventoryValidationError,
  MissingUnitCostError,
  ProductNotStockableError,
  QuantityNotPositiveError,
  ReversalLayersConsumedError,
  ReversalOfReversalError,
  UnknownBranchError,
  UnknownDocumentError,
  UnknownProductError,
  UnknownVariantError,
  UnknownWarehouseError,
  VariantForeignError,
  VariantNotAllowedError,
  VariantRequiredError,
  WarehouseHasStockError,
} from '../domain/inventory-errors';

/**
 * Inventory failures in their HTTP shape (S17-S24).
 *
 * The code and the message come from `packages/contracts`, so the panel switches on the
 * same values the API sends; the same message travels in `details` and in
 * `fieldErrors`, so the form shows it next to the input that produced it. A failure that
 * is not one of these is a bug and travels untouched, so the global filter turns it into
 * the 500 envelope. Nothing here puts a stored value into a message: the sentences are
 * the constants of the contract.
 */
const CONFLICT = describeStatus(409).code;
const NOT_FOUND = describeStatus(404).code;

export function unauthenticated(): UnauthorizedException {
  return new UnauthorizedException();
}

/** 403 of the matrix: signed in, but the role does not carry the capability (S24). */
export function forbidden(): ApiErrorException {
  return new ApiErrorException(403, {
    code: INVENTORY_ERROR_CODES.forbidden,
    message: INVENTORY_ERROR_MESSAGES.forbidden,
  });
}

/** 404: no such row inside the session's business (S17, S18, S21). */
export function notFound(message: string): ApiErrorException {
  return new ApiErrorException(404, { code: NOT_FOUND, message });
}

export function unknownWarehouse(): ApiErrorException {
  return notFound(INVENTORY_ERROR_MESSAGES.unknownWarehouse);
}

export function unknownDocument(): ApiErrorException {
  return notFound(INVENTORY_ERROR_MESSAGES.unknownDocument);
}

export function unknownBranch(): ApiErrorException {
  return notFound(INVENTORY_ERROR_MESSAGES.unknownBranch);
}

export function unknownProduct(): ApiErrorException {
  return notFound(INVENTORY_ERROR_MESSAGES.unknownProduct);
}

export function unknownVariant(): ApiErrorException {
  return notFound(INVENTORY_ERROR_MESSAGES.unknownVariant);
}

/**
 * A rejected body with one message, sent both as the flat `details` list it always was
 * and as `fieldErrors`, so the screen places it next to its input.
 */
export function invalidField(field: string, message: string): ApiErrorException {
  return new ApiErrorException(400, VALIDATION_ERROR, [message], [{ field, message }]);
}

/** 409 with its own sentence, next to the field the contract assigns it. */
function conflict(message: string, field?: string): ApiErrorException {
  const fieldErrors: readonly FieldError[] | undefined =
    field === undefined ? undefined : [{ field, message }];
  return new ApiErrorException(409, { code: CONFLICT, message }, [message], fieldErrors);
}

/** The field of a 409 whose message the contract already maps to one input. */
function conflictFieldOf(message: string): string | undefined {
  return INVENTORY_VALIDATION_FIELD_BY_MESSAGE[message];
}

/** Maps the domain failures of the inventory use cases to their HTTP answers. */
export function throwInventoryError(error: unknown): never {
  if (error instanceof InventoryValidationError) {
    throw invalidField(error.field, error.message);
  }
  if (error instanceof QuantityNotPositiveError || error instanceof InvalidQuantityError) {
    throw invalidField('quantity', error.message);
  }
  if (
    error instanceof ProductNotStockableError ||
    error instanceof VariantRequiredError ||
    error instanceof VariantNotAllowedError ||
    error instanceof VariantForeignError ||
    error instanceof EmptyDocumentError ||
    error instanceof DuplicateDocumentLineError ||
    error instanceof MissingUnitCostError ||
    error instanceof CostNotAllowedError ||
    error instanceof InvalidCurrencyError
  ) {
    throw invalidField(error.field, error.message);
  }
  // S17: the stored state refuses the change; the client fixes it first (409).
  if (
    error instanceof DuplicateWarehouseNameError ||
    error instanceof WarehouseHasStockError ||
    error instanceof InactiveWarehouseCannotBeDefaultError ||
    error instanceof DefaultWarehouseCannotBeDeactivatedError ||
    error instanceof InsufficientStockError ||
    error instanceof DocumentAlreadyReversedError ||
    error instanceof ReversalOfReversalError ||
    error instanceof DocumentNotPostedError ||
    error instanceof ReversalLayersConsumedError
  ) {
    throw conflict(error.message, conflictFieldOf(error.message));
  }
  // S17, S18, S21: no such row inside the session's business (404).
  if (
    error instanceof UnknownWarehouseError ||
    error instanceof UnknownDocumentError ||
    error instanceof UnknownBranchError ||
    error instanceof UnknownProductError ||
    error instanceof UnknownVariantError
  ) {
    throw notFound(error.message);
  }
  if (error instanceof InventoryForbiddenError) {
    throw forbidden();
  }
  if (error instanceof InventoryUnauthenticatedError) {
    throw unauthenticated();
  }
  throw error;
}
