import { UnauthorizedException } from '@nestjs/common';
import {
  CATALOG_ERROR_CODES,
  CATALOG_ERROR_MESSAGES,
  PRICE_ERROR_MESSAGES,
  type FieldError,
} from '@mipyme-os/contracts';
import { ApiErrorException } from '../../../platform/http/api-error.exception';
import { VALIDATION_ERROR, describeStatus } from '../../../platform/http/error-envelope';
import {
  BarcodeUnitNotAllowedError,
  BarcodeVariantNotAllowedError,
  BarcodeVariantRequiredError,
  CatalogForbiddenError,
  CatalogUnauthenticatedError,
  CatalogValidationError,
  CategoryCycleError,
  ComboComponentsRequiredError,
  ComboComponentsTooManyError,
  ComboNestingError,
  ComboSelfReferenceError,
  ComponentVariantNotAllowedError,
  ComponentVariantRequiredError,
  DuplicateBarcodeError,
  DuplicateCategoryNameError,
  DuplicateComboComponentError,
  DuplicateSkuError,
  DuplicateUnitConversionError,
  DuplicateUnitError,
  DuplicateVariantCombinationError,
  FractionalComboQuantityError,
  InvalidQuantityError,
  NotAComboProductError,
  ProductKindTrackingModeError,
  ProductTypeChangeError,
  ProductHasStockError,
  UnitConversionInUseError,
  UnknownBarcodeError,
  UnknownCategoryError,
  UnknownConversionError,
  UnknownProductError,
  UnknownUnitError,
  UnknownVariantError,
  VariantlessBarcodeError,
  VariantlessComboComponentError,
  VariantRequiresStockableProductError,
} from '../domain/catalog-errors';
import {
  DefaultPriceListDeactivationError,
  DuplicatePriceListNameError,
  InactivePriceListCannotBeDefaultError,
  InvalidPriceAmountError,
  InvalidPriceCurrencyError,
  OverlappingPriceError,
  PastPriceCannotChangeError,
  PriceEndBeforeStartError,
  PriceEndInThePastError,
  PriceListDefaultConflictError,
  PriceStartsInThePastError,
  PriceUnitNotConvertibleError,
  PriceVariantForeignError,
  PriceVariantNotAllowedError,
  PriceVariantRequiredError,
  UnknownPriceError,
  UnknownPriceListError,
} from '../domain/price-errors';

/**
 * Catalog failures in their HTTP shape (S8-S12).
 *
 * The code and the message come from `packages/contracts`, so the panel switches
 * on the same values the API sends; the same message travels in `details` and in
 * `fieldErrors`, so the form shows it next to the input that produced it. A
 * failure the contract has no message for — a duplicate unit, an unknown
 * conversion — keeps the contract's neutral code and its domain sentence; adding
 * new contract text would be a contract change, which this block does not make.
 *
 * A failure that is not one of these is a bug and travels untouched, so the global
 * filter turns it into the 500 envelope. Nothing here puts a SKU, a barcode or any
 * other stored value into the message: the sentences are the constants of the
 * contract.
 */
const CONFLICT = describeStatus(409).code;
const NOT_FOUND = describeStatus(404).code;

export function unauthenticated(): UnauthorizedException {
  return new UnauthorizedException();
}

/** 403 of the matrix: signed in, but the role does not carry the capability (S12). */
export function forbidden(): ApiErrorException {
  return new ApiErrorException(403, {
    code: CATALOG_ERROR_CODES.forbidden,
    message: CATALOG_ERROR_MESSAGES.forbidden,
  });
}

/** 404: no such row inside the session's business (S8-S11). */
export function notFound(message: string): ApiErrorException {
  return new ApiErrorException(404, { code: NOT_FOUND, message });
}

export function unknownCategory(): ApiErrorException {
  return notFound(CATALOG_ERROR_MESSAGES.unknownCategory);
}

export function unknownUnit(): ApiErrorException {
  return notFound(CATALOG_ERROR_MESSAGES.unknownUnit);
}

export function unknownProduct(): ApiErrorException {
  return notFound(CATALOG_ERROR_MESSAGES.unknownProduct);
}

export function unknownVariant(): ApiErrorException {
  return notFound(CATALOG_ERROR_MESSAGES.unknownVariant);
}

export function unknownBarcode(): ApiErrorException {
  return notFound(CATALOG_ERROR_MESSAGES.unknownBarcode);
}

/** 404 of a price list the business does not have (S35). */
export function unknownPriceList(): ApiErrorException {
  return notFound(PRICE_ERROR_MESSAGES.unknownPriceList);
}

/** 404 of a price the business does not have (S37). */
export function unknownPrice(): ApiErrorException {
  return notFound(PRICE_ERROR_MESSAGES.unknownPrice);
}

/**
 * A rejected body with one message, sent both as the flat `details` list it always
 * was and as `fieldErrors`, so the screen places it next to its input.
 */
export function invalidField(field: string, message: string): ApiErrorException {
  return new ApiErrorException(400, VALIDATION_ERROR, [message], [{ field, message }]);
}

/** 409 with its own sentence, optionally next to the field that produced it. */
function conflict(message: string, field?: string): ApiErrorException {
  const fieldErrors: readonly FieldError[] | undefined =
    field === undefined ? undefined : [{ field, message }];
  return new ApiErrorException(409, { code: CONFLICT, message }, [message], fieldErrors);
}

/** Maps the domain failures of the catalog use cases to their HTTP answers. */
export function throwCatalogError(error: unknown): never {
  if (error instanceof CatalogValidationError) {
    throw invalidField(error.field, error.message);
  }
  if (error instanceof InvalidQuantityError) {
    throw invalidField('quantity', error.message);
  }
  if (error instanceof DuplicateSkuError) {
    throw conflict(error.message, 'sku');
  }
  if (error instanceof DuplicateBarcodeError) {
    throw conflict(error.message, 'code');
  }
  if (error instanceof DuplicateCategoryNameError) {
    throw conflict(error.message, 'name');
  }
  if (error instanceof CategoryCycleError) {
    throw conflict(error.message);
  }
  if (error instanceof UnitConversionInUseError) {
    throw conflict(error.message);
  }
  if (error instanceof DuplicateUnitError) {
    throw conflict(error.message, 'name');
  }
  if (error instanceof DuplicateUnitConversionError) {
    throw conflict(error.message);
  }
  if (error instanceof UnknownCategoryError) {
    throw notFound(error.message);
  }
  if (error instanceof UnknownUnitError) {
    throw notFound(error.message);
  }
  if (error instanceof UnknownProductError) {
    throw notFound(error.message);
  }
  if (error instanceof UnknownVariantError) {
    throw notFound(error.message);
  }
  // S14: the kind is chosen at creation; naming another one is the 409 of the row.
  if (error instanceof ProductTypeChangeError) {
    throw conflict(error.message, error.field);
  }
  if (error instanceof DuplicateVariantCombinationError) {
    throw conflict(error.message, 'attributes');
  }
  // S29, S30, S31: the kind, the product and the variant of a refused body are
  // validation errors of the field that produced them.
  if (error instanceof ProductKindTrackingModeError) {
    throw invalidField('trackingMode', error.message);
  }
  if (error instanceof VariantRequiresStockableProductError) {
    throw invalidField('type', error.message);
  }
  if (error instanceof BarcodeUnitNotAllowedError) {
    throw invalidField(error.field, error.message);
  }
  if (error instanceof BarcodeVariantRequiredError) {
    throw invalidField(error.field, error.message);
  }
  if (error instanceof BarcodeVariantNotAllowedError) {
    throw invalidField(error.field, error.message);
  }
  // S32: every rule of the component list is a 400 next to the list that broke it.
  if (
    error instanceof ComboComponentsRequiredError ||
    error instanceof ComboComponentsTooManyError ||
    error instanceof ComboNestingError ||
    error instanceof ComboSelfReferenceError ||
    error instanceof ComponentVariantRequiredError ||
    error instanceof ComponentVariantNotAllowedError ||
    error instanceof DuplicateComboComponentError
  ) {
    throw invalidField(error.field, error.message);
  }
  // S14, S32: only a combo has components, and the kind cannot change (409).
  if (error instanceof NotAComboProductError) {
    throw conflict(error.message, error.field);
  }
  // S31, S32: the state already stored refuses the change; the client fixes the
  // stored row first (decision 0014).
  if (error instanceof VariantlessBarcodeError) {
    throw conflict(error.message, error.field);
  }
  if (error instanceof VariantlessComboComponentError) {
    throw conflict(error.message, error.field);
  }
  if (error instanceof FractionalComboQuantityError) {
    throw conflict(error.message, error.field);
  }
  if (error instanceof ProductHasStockError) {
    // S23: the guard the inventory module answers, next to the change it refused.
    throw conflict(error.message, error.field);
  }
  if (error instanceof UnknownBarcodeError) {
    throw notFound(error.message);
  }
  if (error instanceof UnknownConversionError) {
    throw notFound(error.message);
  }
  // S35, S37: no such list or price in the session's business (404).
  if (error instanceof UnknownPriceListError || error instanceof UnknownPriceError) {
    throw notFound(error.message);
  }
  // S35: the stored state refuses the change; the client fixes the flags first, so
  // these are 409s next to the field that produced each one.
  if (error instanceof DuplicatePriceListNameError) {
    throw conflict(error.message, 'name');
  }
  if (error instanceof DefaultPriceListDeactivationError) {
    throw conflict(error.message);
  }
  if (error instanceof InactivePriceListCannotBeDefaultError) {
    throw conflict(error.message);
  }
  // S35: the single default flag did not move after all; the client retries.
  if (error instanceof PriceListDefaultConflictError) {
    throw conflict(error.message);
  }
  // S36, S37: the range of the price conflicts with the stored history.
  if (error instanceof OverlappingPriceError || error instanceof PastPriceCannotChangeError) {
    throw conflict(error.message);
  }
  // S36, S37: the body of the price is refused next to the input it belongs to.
  if (error instanceof PriceStartsInThePastError) {
    throw invalidField('validFrom', error.message);
  }
  if (error instanceof PriceEndInThePastError || error instanceof PriceEndBeforeStartError) {
    throw invalidField('validTo', error.message);
  }
  if (error instanceof PriceUnitNotConvertibleError) {
    throw invalidField('unitId', error.message);
  }
  if (error instanceof PriceVariantNotAllowedError || error instanceof PriceVariantForeignError) {
    throw invalidField('variantId', error.message);
  }
  if (error instanceof PriceVariantRequiredError) {
    throw invalidField('productId', error.message);
  }
  if (error instanceof InvalidPriceAmountError || error instanceof InvalidPriceCurrencyError) {
    throw invalidField(error.field, error.message);
  }
  if (error instanceof CatalogForbiddenError) {
    throw forbidden();
  }
  if (error instanceof CatalogUnauthenticatedError) {
    throw unauthenticated();
  }
  throw error;
}

/** 404 for a conversion the path names but the business does not have (S9). */
export function unknownConversion(): ApiErrorException {
  return notFound(new UnknownConversionError().message);
}
