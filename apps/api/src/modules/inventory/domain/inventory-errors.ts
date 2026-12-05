import { INVENTORY_ERROR_MESSAGES, type InventoryField } from '@mipyme-os/contracts';

/**
 * Domain failures of the inventory block (S17-S24).
 *
 * Unlike the identity errors, these carry the **Spanish message of the contract**
 * as their `message`: the wording of an inventory refusal is part of
 * `inventory.ts`, several failures are 409 with their own sentence, and the
 * interface layer only has to pick the envelope code. `field` names the input the
 * message belongs to, so the form shows it next to the right box.
 *
 * A code path that reads `error.message` for a decision would break that rule; the
 * interface switches on the class (or on `name`) instead.
 */

/** Base of every typed inventory failure, so callers can catch one type. */
export abstract class InventoryError extends Error {
  protected constructor(message: string) {
    super(message);
    this.name = this.constructor.name;
  }
}

/** An inventory body or query that the database would reject with a 500 (HTTP 400). */
export class InventoryValidationError extends InventoryError {
  readonly field: InventoryField;

  constructor(message: string, field: InventoryField) {
    super(message);
    this.field = field;
  }
}

/** The warehouse name is taken inside the branch, ignoring case (S17, HTTP 409). */
export class DuplicateWarehouseNameError extends InventoryError {
  constructor() {
    super(INVENTORY_ERROR_MESSAGES.duplicateWarehouseName);
  }
}

/** The warehouse still holds stock, so it cannot be deactivated (S17, HTTP 409). */
export class WarehouseHasStockError extends InventoryError {
  constructor() {
    super(INVENTORY_ERROR_MESSAGES.warehouseHasStock);
  }
}

/** An inactive warehouse cannot become the default one (S17, HTTP 409). */
export class InactiveWarehouseCannotBeDefaultError extends InventoryError {
  constructor() {
    super(INVENTORY_ERROR_MESSAGES.inactiveWarehouseCannotBeDefault);
  }
}

/** The default warehouse cannot be deactivated; the flag moves first (S17, HTTP 409). */
export class DefaultWarehouseCannotBeDeactivatedError extends InventoryError {
  constructor() {
    super(INVENTORY_ERROR_MESSAGES.defaultWarehouseCannotBeDeactivated);
  }
}

/** An exit beyond the available stock, with negative stock off (S18, S20, HTTP 409). */
export class InsufficientStockError extends InventoryError {
  constructor() {
    super(INVENTORY_ERROR_MESSAGES.insufficientStock);
  }
}

/** A document is reversed at most once (S21, HTTP 409). */
export class DocumentAlreadyReversedError extends InventoryError {
  constructor() {
    super(INVENTORY_ERROR_MESSAGES.documentAlreadyReversed);
  }
}

/** A reversal is never reversed (S21, HTTP 409). */
export class ReversalOfReversalError extends InventoryError {
  constructor() {
    super(INVENTORY_ERROR_MESSAGES.reversalOfReversal);
  }
}

/** Only a posted document is reversible (S21, HTTP 409). */
export class DocumentNotPostedError extends InventoryError {
  constructor() {
    super(INVENTORY_ERROR_MESSAGES.documentNotPosted);
  }
}

/**
 * Reversing an entry whose layers a later exit already consumed (S21, HTTP 409).
 *
 * The inverse of a receipt must take back exactly what the receipt put in; once an
 * exit consumed part of a layer, undoing the receipt would remove stock somebody
 * else already took, so the correct move is a new document, not a reversal.
 */
export class ReversalLayersConsumedError extends InventoryError {
  constructor() {
    super(INVENTORY_ERROR_MESSAGES.reversalLayersConsumed);
  }
}

/** A quantity of zero or less: every request sends positive quantities (S21, HTTP 400). */
export class QuantityNotPositiveError extends InventoryError {
  readonly field: InventoryField = 'quantity';

  constructor() {
    super(INVENTORY_ERROR_MESSAGES.quantityNotPositive);
  }
}

/**
 * A decimal quantity for a product that is not sold by weight (S10, S18, HTTP 400).
 * It is its own class because the rule is the product's, not the field's.
 */
export class InvalidQuantityError extends InventoryError {
  readonly field: InventoryField = 'quantity';

  constructor() {
    super(INVENTORY_ERROR_MESSAGES.invalidQuantity);
  }
}

/** Only a stockable product holds stock (S18, HTTP 400). */
export class ProductNotStockableError extends InventoryError {
  readonly field: InventoryField = 'productId';

  constructor() {
    super(INVENTORY_ERROR_MESSAGES.productNotStockable);
  }
}

/** A product with variants needs one (S18, HTTP 400). */
export class VariantRequiredError extends InventoryError {
  readonly field: InventoryField = 'variantId';

  constructor() {
    super(INVENTORY_ERROR_MESSAGES.variantRequired);
  }
}

/** A product without variants refuses one (S18, HTTP 400). */
export class VariantNotAllowedError extends InventoryError {
  readonly field: InventoryField = 'variantId';

  constructor() {
    super(INVENTORY_ERROR_MESSAGES.variantNotAllowed);
  }
}

/** The variant belongs to another product (S18, HTTP 400). */
export class VariantForeignError extends InventoryError {
  readonly field: InventoryField = 'variantId';

  constructor() {
    super(INVENTORY_ERROR_MESSAGES.variantForeign);
  }
}

/** A document without lines (S21, HTTP 400). */
export class EmptyDocumentError extends InventoryError {
  readonly field: InventoryField = 'lines';

  constructor() {
    super(INVENTORY_ERROR_MESSAGES.emptyDocument);
  }
}

/** The same product and variant twice in one document (S21, HTTP 400). */
export class DuplicateDocumentLineError extends InventoryError {
  readonly field: InventoryField = 'lines';

  constructor() {
    super(INVENTORY_ERROR_MESSAGES.duplicateDocumentLine);
  }
}

/** A receipt line without its unit cost and currency (S21, HTTP 400). */
export class MissingUnitCostError extends InventoryError {
  readonly field: InventoryField = 'unitCost';

  constructor() {
    super(INVENTORY_ERROR_MESSAGES.missingUnitCost);
  }
}

/** An exit line that carries a cost (S19, S21, HTTP 400). */
export class CostNotAllowedError extends InventoryError {
  readonly field: InventoryField = 'unitCost';

  constructor() {
    super(INVENTORY_ERROR_MESSAGES.costNotAllowed);
  }
}

/** A currency outside the kernel set (S19, HTTP 400). */
export class InvalidCurrencyError extends InventoryError {
  readonly field: InventoryField = 'currency';

  constructor() {
    super(INVENTORY_ERROR_MESSAGES.invalidCurrency);
  }
}

/** No such warehouse inside the session's business (S17, HTTP 404). */
export class UnknownWarehouseError extends InventoryError {
  constructor() {
    super(INVENTORY_ERROR_MESSAGES.unknownWarehouse);
  }
}

/** No such document inside the session's business (S21, HTTP 404). */
export class UnknownDocumentError extends InventoryError {
  constructor() {
    super(INVENTORY_ERROR_MESSAGES.unknownDocument);
  }
}

/** No such branch inside the session's business (S17, HTTP 404). */
export class UnknownBranchError extends InventoryError {
  constructor() {
    super(INVENTORY_ERROR_MESSAGES.unknownBranch);
  }
}

/** No such product inside the session's business (S18, HTTP 404). */
export class UnknownProductError extends InventoryError {
  constructor() {
    super(INVENTORY_ERROR_MESSAGES.unknownProduct);
  }
}

/** No such variant inside the session's business (S18, HTTP 404). */
export class UnknownVariantError extends InventoryError {
  constructor() {
    super(INVENTORY_ERROR_MESSAGES.unknownVariant);
  }
}

/** The session is gone or names no active user of the business (HTTP 401). */
export class InventoryUnauthenticatedError extends InventoryError {
  constructor() {
    super('Necesitas iniciar sesión para continuar.');
  }
}

/** The role does not carry the capability the endpoint needs (S24, HTTP 403). */
export class InventoryForbiddenError extends InventoryError {
  constructor() {
    super(INVENTORY_ERROR_MESSAGES.forbidden);
  }
}
