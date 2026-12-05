import {
  CATALOG_ERROR_MESSAGES,
  CATALOG_VALIDATION_MESSAGES,
  type CatalogField,
} from '@mipyme-os/contracts';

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

/** A service or a combo with a tracking mode other than `none` (S29, S32, HTTP 400). */
export class ProductKindTrackingModeError extends CatalogError {
  constructor() {
    super(CATALOG_ERROR_MESSAGES.serviceWithTrackingMode);
  }
}

/** Only a stockable product can have variants (S30, HTTP 400). */
export class VariantRequiresStockableProductError extends CatalogError {
  constructor() {
    super(CATALOG_ERROR_MESSAGES.variantRequiresStockableProduct);
  }
}

/** The attribute combination already exists in that product (S30, HTTP 409). */
export class DuplicateVariantCombinationError extends CatalogError {
  constructor() {
    super(CATALOG_ERROR_MESSAGES.duplicateVariantCombination);
  }
}

/** No such variant inside the session's business, or inside that product (S30, HTTP 404). */
export class UnknownVariantError extends CatalogError {
  constructor() {
    super(CATALOG_ERROR_MESSAGES.unknownVariant);
  }
}

/** The product has variants and the barcode names none of them (S31, HTTP 400). */
export class BarcodeVariantRequiredError extends CatalogError {
  readonly field: CatalogField = 'variantId';

  constructor() {
    super(CATALOG_ERROR_MESSAGES.barcodeVariantRequired);
  }
}

/** The product has no variants and the barcode names one (S31, HTTP 400). */
export class BarcodeVariantNotAllowedError extends CatalogError {
  readonly field: CatalogField = 'variantId';

  constructor() {
    super(CATALOG_ERROR_MESSAGES.barcodeVariantNotAllowed);
  }
}

/** A combo without components (S32, HTTP 400). */
export class ComboComponentsRequiredError extends CatalogError {
  readonly field: CatalogField = 'components';

  constructor() {
    super(CATALOG_ERROR_MESSAGES.comboComponentsRequired);
  }
}

/** More components than a combo may hold (S32, HTTP 400). */
export class ComboComponentsTooManyError extends CatalogError {
  readonly field: CatalogField = 'components';

  constructor() {
    super(CATALOG_ERROR_MESSAGES.comboComponentsTooMany);
  }
}

/** A combo listed as a component of another combo (S32, HTTP 400). */
export class ComboNestingError extends CatalogError {
  readonly field: CatalogField = 'components';

  constructor() {
    super(CATALOG_ERROR_MESSAGES.comboNesting);
  }
}

/** A combo listed as one of its own components (S32, HTTP 400). */
export class ComboSelfReferenceError extends CatalogError {
  readonly field: CatalogField = 'components';

  constructor() {
    super(CATALOG_ERROR_MESSAGES.comboSelfReference);
  }
}

/** The component product has variants and the component names none (S32, HTTP 400). */
export class ComponentVariantRequiredError extends CatalogError {
  readonly field: CatalogField = 'components';

  constructor() {
    super(CATALOG_ERROR_MESSAGES.componentVariantRequired);
  }
}

/** The component product has no variants and the component names one (S32, HTTP 400). */
export class ComponentVariantNotAllowedError extends CatalogError {
  readonly field: CatalogField = 'components';

  constructor() {
    super(CATALOG_ERROR_MESSAGES.componentVariantNotAllowed);
  }
}

/** The same product and variant appear twice in one combo (S32, HTTP 400). */
export class DuplicateComboComponentError extends CatalogError {
  readonly field: CatalogField = 'components';

  constructor() {
    super(CATALOG_ERROR_MESSAGES.duplicateComboComponent);
  }
}

/** A request that asks for another kind of product (S14, HTTP 409). */
export class ProductTypeChangeError extends CatalogError {
  readonly field: CatalogField = 'type';

  constructor() {
    super(CATALOG_ERROR_MESSAGES.productTypeChange);
  }
}

/**
 * The component list of a product that is not a combo (S32, HTTP 409).
 *
 * It is a conflict with the stored row and not a malformed body: the body of a
 * combo request is well formed for a stockable product too, which simply has no
 * component list, and the kind cannot change afterwards (S14).
 */
export class NotAComboProductError extends CatalogError {
  readonly field: CatalogField = 'components';

  constructor() {
    super(CATALOG_ERROR_MESSAGES.notAComboProduct);
  }
}

/** A service or a combo barcode that names a unit other than its base (S29, HTTP 400). */
export class BarcodeUnitNotAllowedError extends CatalogError {
  readonly field: CatalogField = 'unitId';

  constructor() {
    super(CATALOG_ERROR_MESSAGES.barcodeUnitNotAllowed);
  }
}

/**
 * The first variant of a product that still has an active code without one
 * (S31, HTTP 409).
 *
 * The code would end up naming no variant of a product that has them, which is the
 * state decision 0014 says can never exist. The client deactivates the code first.
 */
export class VariantlessBarcodeError extends CatalogError {
  readonly field = 'barcodes';

  constructor() {
    super(CATALOG_ERROR_MESSAGES.variantlessBarcode);
  }
}

/**
 * The first variant of a product a combo uses without naming a variant (S32,
 * HTTP 409): the stored component would break the rule that a product with
 * variants names one.
 */
export class VariantlessComboComponentError extends CatalogError {
  readonly field = 'components';

  constructor() {
    super(CATALOG_ERROR_MESSAGES.variantlessComboComponent);
  }
}

/**
 * A product that stops being sold by weight while a combo holds a fractional
 * quantity of it (S32, HTTP 409): the stored component would be illegal.
 */
export class FractionalComboQuantityError extends CatalogError {
  readonly field = 'soldByWeight';

  constructor() {
    super(CATALOG_ERROR_MESSAGES.fractionalComboQuantity);
  }
}

/**
 * A product that already holds stock cannot change its base unit or stop being sold
 * by weight (S23, HTTP 409).
 *
 * The stock of the product is stored in its base unit (S9) and a decimal quantity is
 * only legal while it is sold by weight (S10), so either change would reinterpret the
 * movements already stored. The inventory module answers through its own port; the
 * `field` names the change that was refused.
 */
export class ProductHasStockError extends CatalogError {
  readonly field: CatalogField;

  constructor(field: 'baseUnitId' | 'soldByWeight') {
    super(CATALOG_ERROR_MESSAGES.productHasStock);
    this.field = field;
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
