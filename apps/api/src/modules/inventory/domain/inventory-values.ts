import Decimal from 'decimal.js';
import {
  INVENTORY_COST_MAX_INTEGER_DIGITS,
  INVENTORY_COST_MAX_SCALE,
  INVENTORY_DOCUMENT_REASON_MAX_LENGTH,
  INVENTORY_ERROR_MESSAGES,
  INVENTORY_QUANTITY_MAX_INTEGER_DIGITS,
  INVENTORY_QUANTITY_MAX_SCALE,
  INVENTORY_VALIDATION_MESSAGES,
  INVENTORY_WAREHOUSE_NAME_MAX_LENGTH,
  type InventoryField,
} from '@mipyme-os/contracts';
import { isSupportedCurrency } from '../../../kernel/money';
import {
  InvalidCurrencyError,
  InvalidQuantityError,
  InventoryValidationError,
  QuantityNotPositiveError,
} from './inventory-errors';

/**
 * Exact decimals and texts of the inventory block (S17-S21), written once.
 *
 * The same numbers are in the migration's check constraints, because the database
 * is the last line of defence. The domain refuses first with the Spanish message
 * and the field of the contract, so a value PostgreSQL cannot store never becomes
 * a 500.
 *
 * Rules that this module is the only place to enforce:
 *
 * 1. **Never a JavaScript `number`** (S6). A float loses digits and `numeric` does
 *    not fit in 53 bits; a `number` is refused at runtime even when it is whole,
 *    because it means the caller already lost the exactness upstream.
 * 2. **A quantity is greater than zero and has at most 4 decimal places**
 *    (`numeric(18,4)`, S18, S21). The requests always send positive quantities: the
 *    document type decides the sign (S21).
 * 3. **A decimal quantity needs a product sold by weight** (S10, S18), and the
 *    product's facts arrive as plain data because the inventory domain never
 *    imports the catalog module.
 * 4. **A cost is greater than or equal to zero and has at most 8 decimal places**
 *    (`numeric(24,8)`, S19), and a currency is one of the kernel set: costs of
 *    different currencies are never added together.
 * 5. **A text is trimmed and bounded**, the same normalization the catalog uses,
 *    because the unique index compares `lower(name)` and PostgreSQL's `text` cannot
 *    hold `\u0000`.
 */

/**
 * Precision of decision 0001: 40 significant digits, and never exponential
 * notation, so `toString()` is valid `numeric` input.
 */
const DECIMAL = Decimal.clone({ precision: 40, toExpPos: 1e9, toExpNeg: -1e9 });

/** Plain decimal literal: no separators, no hex, no `NaN`/`Infinity`. */
const DECIMAL_LITERAL = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

/**
 * Longest literal accepted, in characters, and largest exponent in absolute value.
 *
 * Both bounds exist because a literal is turned into a `Decimal` **before** its
 * magnitude is checked: `1e999999999` is ten characters and used to expand to a
 * billion digits — an out-of-memory kill, not a 400. Forty characters and an
 * exponent of ±30 sit far beyond what a quantity of `numeric(18,4)` or a cost of
 * `numeric(24,8)` can hold, so a value refused here could never be stored.
 */
const DECIMAL_LITERAL_MAX_LENGTH = 40;
const DECIMAL_EXPONENT_MAX = 30;

/** The digits before the point of a value, which is what a `numeric(p,s)` bounds. */
function integerDigits(value: Decimal): number {
  return value.isZero() ? 0 : Math.max(0, value.abs().e + 1);
}

/** Exclusive upper bound of a cost: `numeric(24,8)` keeps 16 integer digits. */
const COST_LIMIT = new DECIMAL(`1${'0'.repeat(INVENTORY_COST_MAX_INTEGER_DIGITS)}`);

/** Control characters, NUL first: PostgreSQL's `text` cannot store `\u0000`. */
const CONTROL_CHARACTERS = /\p{Cc}/u;

/** The kind of decimal this call is parsing, so the message names the right input. */
type DecimalField = 'quantity' | 'unitCost';

function invalidDecimal(field: DecimalField): InventoryValidationError {
  return new InventoryValidationError(
    field === 'quantity'
      ? INVENTORY_VALIDATION_MESSAGES.quantityInvalid
      : INVENTORY_VALIDATION_MESSAGES.unitCostInvalid,
    field,
  );
}

function scaleError(field: DecimalField): InventoryValidationError {
  return new InventoryValidationError(
    field === 'quantity'
      ? INVENTORY_VALIDATION_MESSAGES.quantityScale
      : INVENTORY_VALIDATION_MESSAGES.unitCostScale,
    field,
  );
}

/**
 * Parses an exact decimal and returns its plain form (`0012.30` → `12.3`,
 * `1e3` → `1000`). Refuses a `number`, a separator, a bare point and the
 * `NaN`/`Infinity` literals that decimal.js would accept, and bounds the literal
 * and its exponent **before** any `Decimal` is built (S6): the bounds are the ones
 * the column can hold anyway.
 */
export function parseInventoryDecimal(input: unknown, field: DecimalField): string {
  if (typeof input === 'number') {
    throw invalidDecimal(field);
  }
  if (input === undefined || input === null) {
    throw new InventoryValidationError(
      field === 'quantity'
        ? INVENTORY_VALIDATION_MESSAGES.quantityRequired
        : INVENTORY_VALIDATION_MESSAGES.unitCostInvalid,
      field,
    );
  }
  if (typeof input !== 'string' || !DECIMAL_LITERAL.test(input.trim())) {
    throw invalidDecimal(field);
  }

  const literal = input.trim();
  // Bounds first, so a huge exponent never reaches `Decimal` (S6).
  if (literal.length > DECIMAL_LITERAL_MAX_LENGTH) {
    throw invalidDecimal(field);
  }
  const exponent = /[eE]([+-]?\d+)$/u.exec(literal);
  if (exponent !== null) {
    const value = Number(exponent[1]);
    if (!Number.isSafeInteger(value) || Math.abs(value) > DECIMAL_EXPONENT_MAX) {
      throw invalidDecimal(field);
    }
  }

  return new DECIMAL(literal).toString();
}

/** A quantity greater than zero with at most 4 decimal places (S18, S21). */
export function assertPositiveQuantity(input: unknown): string {
  const value = new DECIMAL(parseInventoryDecimal(input, 'quantity'));

  // `decimal.js` counts zero as positive, so the rule is written as `> 0`.
  if (!value.gt(0)) {
    throw new QuantityNotPositiveError();
  }
  if (value.decimalPlaces() > INVENTORY_QUANTITY_MAX_SCALE) {
    throw scaleError('quantity');
  }
  // `numeric(18,4)` keeps 14 integer digits: a larger quantity is a 400 of the
  // contract, not the 500 the driver would raise.
  if (integerDigits(value) > INVENTORY_QUANTITY_MAX_INTEGER_DIGITS) {
    throw invalidDecimal('quantity');
  }

  return value.toString();
}

/**
 * A quantity of one product: greater than zero, at most 4 decimal places, and
 * decimal only when the product is sold by weight (S10, S18).
 */
export function assertStockQuantity(
  input: unknown,
  facts: { readonly soldByWeight: boolean },
): string {
  const quantity = assertPositiveQuantity(input);

  if (new DECIMAL(quantity).decimalPlaces() > 0 && !facts.soldByWeight) {
    throw new InvalidQuantityError();
  }

  return quantity;
}

/** A unit cost: an exact decimal greater than or equal to zero with at most 8 places (S19). */
export function assertUnitCost(input: unknown): string {
  const value = new DECIMAL(parseInventoryDecimal(input, 'unitCost'));

  if (value.isNegative()) {
    // The sentence of the contract, next to the input that produced it.
    throw new InventoryValidationError(INVENTORY_ERROR_MESSAGES.invalidUnitCost, 'unitCost');
  }
  if (value.decimalPlaces() > INVENTORY_COST_MAX_SCALE) {
    throw scaleError('unitCost');
  }
  // `numeric(24,8)` keeps 16 integer digits: a larger cost is a 400 of the
  // contract, not the 500 the driver would raise.
  if (value.gte(COST_LIMIT)) {
    throw invalidDecimal('unitCost');
  }

  return value.toString();
}

/** A currency of the kernel set (S19); nothing is converted. */
export function assertCostCurrency(input: unknown): string {
  if (typeof input !== 'string' || !isSupportedCurrency(input.trim().toUpperCase())) {
    throw new InvalidCurrencyError();
  }

  return input.trim().toUpperCase();
}

interface TextRules {
  readonly maxLength: number;
  readonly required: string;
  readonly tooLong: string;
  readonly invalid: string;
  readonly field: InventoryField;
  /** Whether an absent or blank value means `null` instead of a refusal. */
  readonly optional?: boolean;
}

/** Shared rule: trimmed, bounded and free of control characters (S17, S21). */
function assertInventoryText(value: unknown, rules: TextRules): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : '';

  if (trimmed === '') {
    // An optional text that arrived blank means "the person wrote none".
    if (rules.optional === true) {
      return null;
    }
    throw new InventoryValidationError(rules.required, rules.field);
  }
  if ([...trimmed].length > rules.maxLength) {
    throw new InventoryValidationError(rules.tooLong, rules.field);
  }
  if (CONTROL_CHARACTERS.test(trimmed)) {
    throw new InventoryValidationError(rules.invalid, rules.field);
  }

  return trimmed;
}

/** The name of a warehouse: trimmed, 1 to 80 characters (S17). */
export function assertWarehouseNameValue(value: unknown): string {
  return (
    assertInventoryText(value, {
      maxLength: INVENTORY_WAREHOUSE_NAME_MAX_LENGTH,
      required: INVENTORY_VALIDATION_MESSAGES.warehouseNameRequired,
      tooLong: INVENTORY_VALIDATION_MESSAGES.warehouseNameTooLong,
      invalid: INVENTORY_VALIDATION_MESSAGES.warehouseNameInvalid,
      field: 'name',
    }) ?? ''
  );
}

/** The reason of a stock document: trimmed, up to 200 characters, or `null` (S21). */
export function assertDocumentReasonValue(value: unknown): string | null {
  return assertInventoryText(value, {
    maxLength: INVENTORY_DOCUMENT_REASON_MAX_LENGTH,
    required: INVENTORY_VALIDATION_MESSAGES.documentReasonInvalid,
    tooLong: INVENTORY_VALIDATION_MESSAGES.documentReasonTooLong,
    invalid: INVENTORY_VALIDATION_MESSAGES.documentReasonInvalid,
    field: 'reason',
    optional: true,
  });
}

/**
 * A reason the document cannot be posted without (S21): an `issue` and a reversal
 * both say why, so the history reads as a reason and not only a move.
 *
 * @throws InventoryValidationError next to `reason` when it is absent or blank.
 */
export function requireDocumentReason(reason: string | null): string {
  if (reason === null) {
    throw new InventoryValidationError(
      INVENTORY_VALIDATION_MESSAGES.documentReasonRequired,
      'reason',
    );
  }
  return reason;
}

/** An id a body must carry: trimmed and non-empty (S17, S18, S21). */
export function assertRequiredId(value: unknown, message: string, field: InventoryField): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new InventoryValidationError(message, field);
  }

  return value.trim();
}
