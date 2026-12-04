import { CATALOG_VALIDATION_MESSAGES, type CatalogField } from '@mipyme-os/contracts';
import { CatalogValidationError } from './catalog-errors';

/**
 * Bounds and normalizations of the catalog values (S8-S11), written once.
 *
 * The same numbers are in the migration's check constraints, because the
 * database is the last line of defence. The domain refuses first with the Spanish
 * message and the field of the contract, so a value PostgreSQL cannot store never
 * becomes a 500: control characters included, because `text` cannot hold `\u0000`
 * and the driver rejects the whole statement.
 *
 * Trimming is what makes " Bebidas" and "Bebidas" the same name, the same symbol
 * and the same SKU — and the unique indexes compare the trimmed, lower-cased
 * value.
 */
export const CATEGORY_NAME_MAX_LENGTH = 80;
export const UNIT_NAME_MAX_LENGTH = 40;
export const UNIT_SYMBOL_MAX_LENGTH = 10;
export const PRODUCT_NAME_MAX_LENGTH = 120;
export const PRODUCT_SKU_MAX_LENGTH = 40;
export const BARCODE_CODE_MAX_LENGTH = 64;

/** Control characters, NUL first: PostgreSQL's `text` cannot store `\u0000`. */
const CONTROL_CHARACTERS = /\p{Cc}/u;

/** Letters, digits, point, hyphen and underscore: a SKU written by a person. */
const SKU_PATTERN = /^[A-Za-z0-9._-]+$/u;

/** The same shape for a barcode, which is also typed or scanned by a person. */
const BARCODE_PATTERN = /^[A-Za-z0-9._-]+$/u;

/** The canonical form of every catalog text: trimmed. */
export function normalizeCatalogText(value: string): string {
  return value.trim();
}

interface TextRules {
  readonly maxLength: number;
  readonly required: string;
  readonly tooLong: string;
  readonly invalid: string;
  readonly pattern?: RegExp;
  readonly field: CatalogField;
}

/**
 * Shared rule: trimmed, required, bounded, without control characters.
 *
 * Exported because block C2 validates the same kind of text with its own
 * messages and its own bounds: a variant name, the name and the value of an
 * attribute (S30). One rule, one place.
 */
export function assertCatalogText(value: unknown, rules: TextRules): string {
  const trimmed = typeof value === 'string' ? normalizeCatalogText(value) : '';

  if (trimmed === '') {
    throw new CatalogValidationError(rules.required, rules.field);
  }
  if ([...trimmed].length > rules.maxLength) {
    throw new CatalogValidationError(rules.tooLong, rules.field);
  }
  if (CONTROL_CHARACTERS.test(trimmed)) {
    throw new CatalogValidationError(rules.invalid, rules.field);
  }
  if (rules.pattern !== undefined && !rules.pattern.test(trimmed)) {
    throw new CatalogValidationError(rules.invalid, rules.field);
  }

  return trimmed;
}

/** A category name: trimmed, 1 to 80 characters (S8). */
export function assertCategoryName(value: unknown): string {
  return assertCatalogText(value, {
    maxLength: CATEGORY_NAME_MAX_LENGTH,
    required: CATALOG_VALIDATION_MESSAGES.categoryNameRequired,
    tooLong: CATALOG_VALIDATION_MESSAGES.categoryNameTooLong,
    invalid: CATALOG_VALIDATION_MESSAGES.categoryNameInvalid,
    field: 'name',
  });
}

/** A unit name: trimmed, 1 to 40 characters (S9). */
export function assertUnitName(value: unknown): string {
  return assertCatalogText(value, {
    maxLength: UNIT_NAME_MAX_LENGTH,
    required: CATALOG_VALIDATION_MESSAGES.unitNameRequired,
    tooLong: CATALOG_VALIDATION_MESSAGES.unitNameTooLong,
    invalid: CATALOG_VALIDATION_MESSAGES.unitNameInvalid,
    field: 'name',
  });
}

/** A unit symbol: trimmed, 1 to 10 characters (S9). */
export function assertUnitSymbol(value: unknown): string {
  return assertCatalogText(value, {
    maxLength: UNIT_SYMBOL_MAX_LENGTH,
    required: CATALOG_VALIDATION_MESSAGES.unitSymbolRequired,
    tooLong: CATALOG_VALIDATION_MESSAGES.unitSymbolTooLong,
    invalid: CATALOG_VALIDATION_MESSAGES.unitSymbolInvalid,
    field: 'symbol',
  });
}

/** A product name: trimmed, 1 to 120 characters (S10). */
export function assertProductName(value: unknown): string {
  return assertCatalogText(value, {
    maxLength: PRODUCT_NAME_MAX_LENGTH,
    required: CATALOG_VALIDATION_MESSAGES.productNameRequired,
    tooLong: CATALOG_VALIDATION_MESSAGES.productNameTooLong,
    invalid: CATALOG_VALIDATION_MESSAGES.productNameInvalid,
    field: 'name',
  });
}

/** A SKU: trimmed, 1 to 40 characters, letters, digits, point, hyphen, underscore (S10). */
export function assertProductSku(value: unknown): string {
  return assertCatalogText(value, {
    maxLength: PRODUCT_SKU_MAX_LENGTH,
    required: CATALOG_VALIDATION_MESSAGES.productSkuRequired,
    tooLong: CATALOG_VALIDATION_MESSAGES.productSkuTooLong,
    invalid: CATALOG_VALIDATION_MESSAGES.productSkuInvalid,
    pattern: SKU_PATTERN,
    field: 'sku',
  });
}

/**
 * A barcode: trimmed, 1 to 64 characters, the same character set as a SKU. The
 * code keeps its case — unlike a SKU, uniqueness is on the exact value, because
 * two codes that differ in case are two codes to a scanner (S11).
 */
export function assertBarcodeCode(value: unknown): string {
  return assertCatalogText(value, {
    maxLength: BARCODE_CODE_MAX_LENGTH,
    required: CATALOG_VALIDATION_MESSAGES.barcodeCodeRequired,
    tooLong: CATALOG_VALIDATION_MESSAGES.barcodeCodeTooLong,
    invalid: CATALOG_VALIDATION_MESSAGES.barcodeCodeInvalid,
    pattern: BARCODE_PATTERN,
    field: 'code',
  });
}
