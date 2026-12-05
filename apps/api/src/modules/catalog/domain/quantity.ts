import Decimal from 'decimal.js';
import { CATALOG_VALIDATION_MESSAGES, type CatalogField } from '@mipyme-os/contracts';
import { CatalogValidationError, InvalidQuantityError } from './catalog-errors';

/**
 * Exact decimals of the catalog: unit conversion factors and quantities (S9, S10).
 *
 * Rules that this module is the only place to enforce:
 *
 * 1. **Never a JavaScript `number`.** A float loses digits and `numeric` does not
 *    fit in 53 bits; a `number` is refused at runtime even when it is whole,
 *    because it means the caller already lost the exactness upstream.
 * 2. **A factor is greater than zero.** A zero or negative factor would turn a
 *    box into nothing, so it is a rejected body and not a stored value.
 * 3. **A decimal quantity needs a product sold by weight** (S10). Every other
 *    product is counted in whole units, and the refusal is its own error class
 *    because the rule belongs to the product, not to the field.
 * 4. **The scale is bounded by the column.** Quantities keep at most 4 decimal
 *    places (`numeric(18,4)`) and factors at most 8 (`numeric(18,8)`), so a value
 *    the database cannot store never leaves the domain. Multiplication is exact:
 *    how a stored quantity is rounded belongs to the stock block, which owns that
 *    column.
 */

/** Decimal places a quantity may hold (`numeric(18,4)`). */
export const CATALOG_QUANTITY_MAX_SCALE = 4;

/** Decimal places a conversion factor may hold (`numeric(18,8)`). */
export const CATALOG_FACTOR_MAX_SCALE = 8;

/**
 * Precision of decision 0001: 40 significant digits, and never exponential
 * notation, so `toString()` is valid `numeric` input.
 */
const DECIMAL = Decimal.clone({ precision: 40, toExpPos: 1e9, toExpNeg: -1e9 });

/** Exclusive upper bound of a factor: `numeric(18,8)` keeps 10 integer digits. */
const CATALOG_FACTOR_LIMIT = new DECIMAL('10000000000');

/** Plain decimal literal: no separators, no hex, no `NaN`/`Infinity`. */
const DECIMAL_LITERAL = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

/** Spanish label of each field, used in the message of a bad decimal. */
const FIELD_LABELS: Readonly<Record<CatalogField, string>> = {
  name: 'nombre',
  parentId: 'categoría superior',
  symbol: 'símbolo',
  factor: 'factor',
  fromUnitId: 'unidad de origen',
  toUnitId: 'unidad de destino',
  sku: 'SKU',
  type: 'tipo',
  baseUnitId: 'unidad base',
  categoryId: 'categoría',
  soldByWeight: 'venta por peso',
  code: 'código de barras',
  unitId: 'unidad',
  quantity: 'cantidad',
  attributes: 'atributos',
  variantId: 'variante',
  components: 'componentes',
  trackingMode: 'modo de rastreo',
  amount: 'importe',
  currency: 'moneda',
  validFrom: 'fecha de inicio',
  validTo: 'fecha de fin',
  priceListId: 'lista de precios',
  priceId: 'precio',
  at: 'instante',
  productId: 'producto',
};

/** A decimal the caller tried to pass as a `number` or as a non-decimal text. */
function invalidDecimal(field: CatalogField): CatalogValidationError {
  return new CatalogValidationError(
    `El valor de ${FIELD_LABELS[field]} no es un decimal exacto.`,
    field,
  );
}

/**
 * Parses an exact decimal and returns its plain form (`0012.30` → `12.3`,
 * `1e3` → `1000`). Refuses a `number`, a separator, a bare point and the
 * `NaN`/`Infinity` literals that decimal.js would accept.
 */
export function parseCatalogDecimal(input: unknown, field: CatalogField): string {
  if (typeof input === 'number') {
    throw invalidDecimal(field);
  }
  if (typeof input !== 'string' || !DECIMAL_LITERAL.test(input.trim())) {
    throw invalidDecimal(field);
  }

  return new DECIMAL(input.trim()).toString();
}

function readDecimal(input: unknown, field: CatalogField): Decimal {
  return new DECIMAL(parseCatalogDecimal(input, field));
}

/**
 * Whether two exact decimals are the same value: `12.00000000` (the padded
 * `numeric(18,8)` the column returns) and `12` (the plain request) are equal.
 */
export function sameDecimal(left: string, right: string): boolean {
  return new DECIMAL(left).eq(new DECIMAL(right));
}

function assertScale(value: Decimal, field: CatalogField, maxScale: number): void {
  if (value.decimalPlaces() > maxScale) {
    throw new CatalogValidationError(
      field === 'quantity'
        ? CATALOG_VALIDATION_MESSAGES.quantityScale
        : CATALOG_VALIDATION_MESSAGES.conversionFactorScale,
      field,
    );
  }
}

/**
 * A conversion factor: an exact decimal greater than zero with at most 8 decimal
 * places (S9). Returns the plain string the column stores.
 */
export function assertPositiveFactor(input: unknown): string {
  const value = readDecimal(input, 'factor');

  // `decimal.js` counts zero as positive, so the rule is written as `> 0`.
  if (!value.gt(0)) {
    throw new CatalogValidationError(CATALOG_VALIDATION_MESSAGES.conversionFactorInvalid, 'factor');
  }
  assertScale(value, 'factor', CATALOG_FACTOR_MAX_SCALE);
  // `numeric(18,8)` holds at most 10 integer digits; more would fail as a 500.
  if (value.gte(CATALOG_FACTOR_LIMIT)) {
    throw new CatalogValidationError(CATALOG_VALIDATION_MESSAGES.conversionFactorInvalid, 'factor');
  }

  return value.toString();
}

/**
 * A quantity of a product (S9, S10): greater than zero, at most 4 decimal places,
 * and decimal only when the product is sold by weight. Returns the plain string,
 * so `3.0000` becomes `3` and a whole quantity is never stored with decimals.
 */
export function assertQuantityForProduct(
  input: unknown,
  product: { readonly soldByWeight: boolean },
): string {
  const value = readDecimal(input, 'quantity');

  // `decimal.js` counts zero as positive, so the rule is written as `> 0`.
  if (!value.gt(0)) {
    throw new CatalogValidationError(CATALOG_VALIDATION_MESSAGES.quantityNotPositive, 'quantity');
  }
  assertScale(value, 'quantity', CATALOG_QUANTITY_MAX_SCALE);
  if (value.decimalPlaces() > 0 && !product.soldByWeight) {
    throw new InvalidQuantityError();
  }

  return value.toString();
}

/**
 * Whether an exact decimal has a fractional part, ignoring the padding of the
 * column: `2.0000` is whole and `2.5000` is not (S32).
 */
export function hasFractionalPart(input: string): boolean {
  return !new DECIMAL(input).isInteger();
}

/**
 * The quantity expressed in the base unit: one `fromUnit` holds `factor` units, so
 * 3 boxes of 12 are 36 units (S9). Exact multiplication, no rounding.
 */
export function convertQuantity(quantity: unknown, factor: unknown): string {
  const amount = readDecimal(quantity, 'quantity');
  if (!amount.gt(0)) {
    throw new CatalogValidationError(CATALOG_VALIDATION_MESSAGES.quantityNotPositive, 'quantity');
  }
  assertScale(amount, 'quantity', CATALOG_QUANTITY_MAX_SCALE);

  const rate = readDecimal(factor, 'factor');
  if (!rate.gt(0)) {
    throw new CatalogValidationError(CATALOG_VALIDATION_MESSAGES.conversionFactorInvalid, 'factor');
  }
  assertScale(rate, 'factor', CATALOG_FACTOR_MAX_SCALE);

  return amount.times(rate).toString();
}
