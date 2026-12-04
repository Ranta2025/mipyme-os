import { CATALOG_VALIDATION_MESSAGES } from '@mipyme-os/contracts';
import {
  BarcodeVariantNotAllowedError,
  BarcodeVariantRequiredError,
  CatalogValidationError,
  UnknownVariantError,
  VariantRequiresStockableProductError,
} from './catalog-errors';
import { assertCatalogText, assertProductSku } from './catalog-values';
import type { ProductType } from './catalog-types';

/**
 * Variants of a product (S30, S31).
 *
 * A variant belongs to one stockable product and is identified inside it by its
 * attribute combination, so two things have to be written once and shared by the
 * create, the edit and the lookup:
 *
 * 1. **the attribute map**: 1 to 5 attributes, every name and every value trimmed
 *    and at most 40 characters, no attribute repeated. Trimming is what makes
 *    `" M "` and `"M"` the same value, exactly like the rest of the catalog.
 * 2. **its canonical key**, the lower-cased form independent of the order of the
 *    keys. The column `catalog_variant.attributes_key` holds it and the unique
 *    index of the product compares it, so the database decides which of two
 *    concurrent creations wins (S30). The key is JSON: a value holding the
 *    separator of a hand-made key would otherwise collide with two attributes.
 *
 * The SKU of a variant keeps the rules and the namespace of the product SKUs
 * (S30): it is validated by `assertProductSku` and the prefix trigger of
 * migration 0007 refuses a collision with any product of the business.
 */

/** Longest name of a variant, in characters, after trimming. */
export const VARIANT_NAME_MAX_LENGTH = 120;

/** Attributes of one variant number between 1 and this value (S30). */
export const VARIANT_ATTRIBUTES_MAX = 5;

/** Longest name or value of one attribute, in characters, after trimming (S30). */
export const VARIANT_ATTRIBUTE_TEXT_MAX_LENGTH = 40;

/** Normalised attributes of one variant: trimmed names and trimmed values. */
export type VariantAttributes = Readonly<Record<string, string>>;

/** The attribute map was not an object of strings at all. */
function invalidAttributes(): CatalogValidationError {
  return new CatalogValidationError(
    CATALOG_VALIDATION_MESSAGES.variantAttributesInvalid,
    'attributes',
  );
}

/**
 * Validates and normalises the attribute map of a variant (S30).
 *
 * @throws CatalogValidationError with the Spanish message of the contract and
 * the `attributes` field for an empty map, more than five attributes, an empty or
 * too long name or value, an attribute repeated ignoring case, a control
 * character (PostgreSQL cannot store `\u0000`) or a value that is not text.
 */
export function normalizeVariantAttributes(input: unknown): VariantAttributes {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw invalidAttributes();
  }

  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length === 0) {
    throw new CatalogValidationError(
      CATALOG_VALIDATION_MESSAGES.variantAttributesRequired,
      'attributes',
    );
  }
  if (entries.length > VARIANT_ATTRIBUTES_MAX) {
    throw new CatalogValidationError(
      CATALOG_VALIDATION_MESSAGES.variantAttributesTooMany,
      'attributes',
    );
  }

  const attributes: Record<string, string> = {};
  const seen = new Set<string>();
  for (const [rawName, rawValue] of entries) {
    if (typeof rawValue !== 'string') {
      throw invalidAttributes();
    }
    const name = assertCatalogText(rawName, {
      maxLength: VARIANT_ATTRIBUTE_TEXT_MAX_LENGTH,
      required: CATALOG_VALIDATION_MESSAGES.variantAttributeNameRequired,
      tooLong: CATALOG_VALIDATION_MESSAGES.variantAttributeNameTooLong,
      invalid: CATALOG_VALIDATION_MESSAGES.variantAttributeInvalid,
      field: 'attributes',
    });
    const value = assertCatalogText(rawValue, {
      maxLength: VARIANT_ATTRIBUTE_TEXT_MAX_LENGTH,
      required: CATALOG_VALIDATION_MESSAGES.variantAttributeValueRequired,
      tooLong: CATALOG_VALIDATION_MESSAGES.variantAttributeValueTooLong,
      invalid: CATALOG_VALIDATION_MESSAGES.variantAttributeInvalid,
      field: 'attributes',
    });

    // JSON keys are case sensitive, so `Talla` and `talla` fit in one object but
    // are one attribute to a person and to the canonical key.
    const folded = name.toLowerCase();
    if (seen.has(folded)) {
      throw new CatalogValidationError(
        CATALOG_VALIDATION_MESSAGES.variantAttributeDuplicate,
        'attributes',
      );
    }
    seen.add(folded);
    attributes[name] = value;
  }

  return attributes;
}

/**
 * The canonical form of an attribute map: the same text for every combination a
 * person would call the same, whatever the order and the case (S30).
 *
 * `{"Talla":"M","Color":"Rojo"}` and `{"color":"rojo","talla":"m"}` are both
 * `[["color","rojo"],["talla","m"]]`, which is what the unique index of the
 * product compares.
 */
export function variantAttributesKey(attributes: VariantAttributes): string {
  const pairs = Object.entries(attributes)
    .map(([name, value]) => [name.trim().toLowerCase(), value.trim().toLowerCase()] as const)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));

  return JSON.stringify(pairs);
}

/**
 * The deterministic text of an attribute map: sorted by name, so the same map is
 * the same string whatever order the database returned it in (S30, S33).
 *
 * `jsonb` does not keep the insertion order of the keys, so the audit trail and
 * the "did this edit change anything" comparison of the use case compare this
 * text and never the raw JSON of the row.
 */
export function variantAttributesText(attributes: VariantAttributes): string {
  const sorted = Object.entries(attributes).sort(([left], [right]) =>
    left.toLowerCase() < right.toLowerCase()
      ? -1
      : left.toLowerCase() > right.toLowerCase()
        ? 1
        : left < right
          ? -1
          : left > right
            ? 1
            : 0,
  );
  return JSON.stringify(Object.fromEntries(sorted));
}

/** A variant name: trimmed, 1 to 120 characters (S30). */
export function assertVariantName(value: unknown): string {
  return assertCatalogText(value, {
    maxLength: VARIANT_NAME_MAX_LENGTH,
    required: CATALOG_VALIDATION_MESSAGES.variantNameRequired,
    tooLong: CATALOG_VALIDATION_MESSAGES.variantNameTooLong,
    invalid: CATALOG_VALIDATION_MESSAGES.variantNameInvalid,
    field: 'name',
  });
}

/**
 * A variant SKU: the same rules as a product SKU (S30), because the two share one
 * namespace per business. The collision itself is decided by the database.
 */
export function assertVariantSku(value: unknown): string {
  return assertProductSku(value);
}

/** Only a stockable product can have variants (S30, HTTP 400). */
export function assertVariantsAllowed(product: { readonly type: ProductType }): void {
  if (product.type !== 'stockable') {
    throw new VariantRequiresStockableProductError();
  }
}

/**
 * Whether a barcode may name the variant it names (S31).
 *
 * `variantExists` is answered by the use case, which resolves the id inside the
 * product: a variant of another product is not a variant of this one.
 *
 * @throws BarcodeVariantRequiredError when the product has variants and the code
 * names none, BarcodeVariantNotAllowedError when it has none and the code names
 * one, UnknownVariantError when the id is not a variant of that product.
 */
export function assertBarcodeVariant(options: {
  readonly variantId: string | null;
  readonly productHasVariants: boolean;
  readonly variantExists: boolean;
}): void {
  const { variantId, productHasVariants, variantExists } = options;

  if (productHasVariants && variantId === null) {
    throw new BarcodeVariantRequiredError();
  }
  if (!productHasVariants && variantId !== null) {
    throw new BarcodeVariantNotAllowedError();
  }
  if (variantId !== null && !variantExists) {
    throw new UnknownVariantError();
  }
}
