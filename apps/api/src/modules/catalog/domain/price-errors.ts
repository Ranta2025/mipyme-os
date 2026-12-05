import { PRICE_ERROR_MESSAGES } from '@mipyme-os/contracts';
import { CatalogError } from './catalog-errors';

/**
 * Domain failures of the price lists (S15, S16, S35-S39).
 *
 * Like the catalog errors, each carries the **Spanish message of the contract**
 * as its `message`, so the wording is decided in one place and the interface only
 * picks the envelope code. A code path that reads `error.message` for a decision
 * would break that rule; the interface switches on the class instead.
 */

/** The list name is taken in the business, ignoring case (S35, HTTP 409). */
export class DuplicatePriceListNameError extends CatalogError {
  constructor() {
    super(PRICE_ERROR_MESSAGES.duplicatePriceListName);
  }
}

/** The default list cannot be deactivated (S35, HTTP 409). */
export class DefaultPriceListDeactivationError extends CatalogError {
  constructor() {
    super(PRICE_ERROR_MESSAGES.defaultPriceListCannotBeDeactivated);
  }
}

/** An inactive list cannot become the default one (S35, HTTP 409). */
export class InactivePriceListCannotBeDefaultError extends CatalogError {
  constructor() {
    super(PRICE_ERROR_MESSAGES.inactivePriceListCannotBeDefault);
  }
}

/**
 * The single default flag of the business did not move after all (S35, HTTP 409).
 *
 * The database's partial unique index `catalog_price_list_single_default_unique`
 * is the last word on "one default per business": the use case moves the flag
 * under the row locks of the business, so this only happens when a writer that
 * skipped those locks got there first. It is a `409` the client retries, never a
 * `500`.
 */
export class PriceListDefaultConflictError extends CatalogError {
  constructor() {
    super(PRICE_ERROR_MESSAGES.defaultPriceListConflict);
  }
}

/** Another price of the same key overlaps the range (S36, HTTP 409). */
export class OverlappingPriceError extends CatalogError {
  constructor() {
    super(PRICE_ERROR_MESSAGES.overlappingPrice);
  }
}

/** A price that already started keeps its amount forever (S37, HTTP 409). */
export class PastPriceCannotChangeError extends CatalogError {
  constructor() {
    super(PRICE_ERROR_MESSAGES.pastPriceCannotChange);
  }
}

/** A new price cannot start in the past (S37, HTTP 400). */
export class PriceStartsInThePastError extends CatalogError {
  constructor() {
    super(PRICE_ERROR_MESSAGES.priceStartsInThePast);
  }
}

/** The end of the range is not later than its start (S36, HTTP 400). */
export class PriceEndBeforeStartError extends CatalogError {
  constructor() {
    super(PRICE_ERROR_MESSAGES.priceEndBeforeStart);
  }
}

/** The end of the range is earlier than the clock (S37, HTTP 400). */
export class PriceEndInThePastError extends CatalogError {
  constructor() {
    super(PRICE_ERROR_MESSAGES.priceEndInThePast);
  }
}

/** The unit has no conversion to the base unit of the product (S36, HTTP 400). */
export class PriceUnitNotConvertibleError extends CatalogError {
  constructor() {
    super(PRICE_ERROR_MESSAGES.priceUnitNotConvertible);
  }
}

/** A product without variants cannot name one (S36, HTTP 400). */
export class PriceVariantNotAllowedError extends CatalogError {
  constructor() {
    super(PRICE_ERROR_MESSAGES.priceVariantNotAllowed);
  }
}

/** A variant price has to name the product the variant belongs to (S36, HTTP 400). */
export class PriceVariantRequiredError extends CatalogError {
  constructor() {
    super(PRICE_ERROR_MESSAGES.priceVariantRequired);
  }
}

/** The variant belongs to another product (S36, HTTP 400). */
export class PriceVariantForeignError extends CatalogError {
  constructor() {
    super(PRICE_ERROR_MESSAGES.priceVariantForeign);
  }
}

/** The amount is not an exact decimal >= 0 that the column can store (S36, HTTP 400). */
export class InvalidPriceAmountError extends CatalogError {
  readonly field = 'amount';

  constructor() {
    super(PRICE_ERROR_MESSAGES.invalidPriceAmount);
  }
}

/** The currency is not one of the kernel set (S36, HTTP 400). */
export class InvalidPriceCurrencyError extends CatalogError {
  readonly field = 'currency';

  constructor() {
    super(PRICE_ERROR_MESSAGES.invalidPriceCurrency);
  }
}

/** No such list inside the session's business (S35, HTTP 404). */
export class UnknownPriceListError extends CatalogError {
  constructor() {
    super(PRICE_ERROR_MESSAGES.unknownPriceList);
  }
}

/** No such price inside the session's business (S37, HTTP 404). */
export class UnknownPriceError extends CatalogError {
  constructor() {
    super(PRICE_ERROR_MESSAGES.unknownPrice);
  }
}
