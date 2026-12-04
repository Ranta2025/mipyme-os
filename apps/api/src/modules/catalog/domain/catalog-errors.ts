import { CATALOG_ERROR_MESSAGES, CATALOG_VALIDATION_MESSAGES, type CatalogField } from '@mipyme-os/contracts';

/**
 * Domain failures of the catalog block (S8-S11).
 *
 * Unlike the identity errors, these carry the **Spanish message of the contract**
 * as their `message`: the wording of a catalog failure is part of `catalog.ts`,
 * several failures are 409 with their own sentence, and the interface layer only
 * has to pick the envelope code. `field` names the input the message belongs to,
 * so the form shows it next to the right box.
 *
 * A code path that reads `error.message` for a decision would break that rule;
 * the interface switches on the class (or on `name`) instead.
 */

/** Base of every typed catalog failure, so callers can catch one type. */
export abstract class CatalogError extends Error {
  protected constructor(message: string) {
    super(message);
    this.name = this.constructor.name;
  }
}

/** A catalog body that the database would reject with a 500 (HTTP 400). */
export class CatalogValidationError extends CatalogError {
  readonly field: CatalogField;

  constructor(message: string, field: CatalogField) {
    super(message);
    this.field = field;
  }
}

/** The SKU is taken inside the business, ignoring case (S10, HTTP 409). */
export class DuplicateSkuError extends CatalogError {
  constructor() {
    super(CATALOG_ERROR_MESSAGES.duplicateSku);
  }
}

/** The barcode is taken inside the business (S11, HTTP 409). */
export class DuplicateBarcodeError extends CatalogError {
  constructor() {
    super(CATALOG_ERROR_MESSAGES.duplicateBarcode);
  }
}

/** The category name is taken among its siblings, ignoring case (S8, HTTP 409). */
export class DuplicateCategoryNameError extends CatalogError {
  constructor() {
    super(CATALOG_ERROR_MESSAGES.duplicateCategoryName);
  }
}

/** The move would make a category its own ancestor (S8, HTTP 409). */
export class CategoryCycleError extends CatalogError {
  constructor() {
    super(CATALOG_ERROR_MESSAGES.categoryCycle);
  }
}

/** Stock or a document already uses the conversion, so it cannot change (S9, HTTP 409). */
export class UnitConversionInUseError extends CatalogError {
  constructor() {
    super(CATALOG_ERROR_MESSAGES.conversionInUse);
  }
}

/** No such category inside the session's business (S8, HTTP 404). */
export class UnknownCategoryError extends CatalogError {
  constructor() {
    super(CATALOG_ERROR_MESSAGES.unknownCategory);
  }
}

/** No such unit inside the session's business (S9, HTTP 404). */
export class UnknownUnitError extends CatalogError {
  constructor() {
    super(CATALOG_ERROR_MESSAGES.unknownUnit);
  }
}

/** No such product inside the session's business (S10, HTTP 404). */
export class UnknownProductError extends CatalogError {
  constructor() {
    super(CATALOG_ERROR_MESSAGES.unknownProduct);
  }
}

/** No such barcode inside the session's business (S11, HTTP 404). */
export class UnknownBarcodeError extends CatalogError {
  constructor() {
    super(CATALOG_ERROR_MESSAGES.unknownBarcode);
  }
}

/**
 * A decimal quantity for a product that is not sold by weight (S10, HTTP 400).
 * It is its own class because the rule is the product's, not the field's.
 */
export class InvalidQuantityError extends CatalogError {
  readonly field: CatalogField = 'quantity';

  constructor() {
    super(CATALOG_VALIDATION_MESSAGES.quantityDecimalNotAllowed);
  }
}

/**
 * The unit name or symbol is taken in the business, ignoring case (S9, HTTP 409).
 *
 * `packages/contracts` has no message for this one and this block does not edit
 * the contract, so the sentence lives here and the interface answers it under the
 * contract's `CONFLICT` code, next to the `name` field. Moving it to
 * `CATALOG_ERROR_MESSAGES` is a contract change for a later task.
 */
export class DuplicateUnitError extends CatalogError {
  constructor() {
    super('Ya existe una unidad con ese nombre o símbolo.');
  }
}

/** The pair of units already has a conversion (S9, HTTP 409). */
export class DuplicateUnitConversionError extends CatalogError {
  constructor() {
    super('Ya existe una conversión entre esas unidades.');
  }
}

/** No such conversion inside the session's business (S9, HTTP 404). */
export class UnknownConversionError extends CatalogError {
  constructor() {
    super('La conversión no existe.');
  }
}

/** The role the database returned does not carry the capability (S12, HTTP 403). */
export class CatalogForbiddenError extends CatalogError {
  constructor() {
    super(CATALOG_ERROR_MESSAGES.forbidden);
  }
}

/** The session's user is gone or deactivated (S12, HTTP 401). */
export class CatalogUnauthenticatedError extends CatalogError {
  constructor() {
    super('La sesión ya no es válida.');
  }
}
