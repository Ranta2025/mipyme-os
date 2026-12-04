import {
  CATALOG_ERROR_MESSAGES,
  CATALOG_PAGE_DEFAULT_LIMIT,
  CATALOG_PAGE_MAX_LIMIT,
  CATALOG_VALIDATION_MESSAGES,
  type CatalogField,
  type CreateBarcodeRequest,
  type CreateCategoryRequest,
  type CreateProductRequest,
  type CreateUnitConversionRequest,
  type CreateUnitRequest,
  type FieldError,
  type UpdateCategoryRequest,
  type UpdateProductRequest,
  type UpdateUnitConversionRequest,
  type UpdateUnitRequest,
} from '@mipyme-os/contracts';
import { ApiErrorException } from '../../../platform/http/api-error.exception';
import { VALIDATION_ERROR } from '../../../platform/http/error-envelope';
import { CatalogValidationError } from '../domain/catalog-errors';
import { normalizeCatalogUuid } from '../domain/catalog-id';
import { decodeProductCursor, type ProductCursor } from '../domain/product-cursor';
import {
  assertBarcodeCode,
  assertCategoryName,
  assertProductName,
  assertProductSku,
  assertUnitName,
  assertUnitSymbol,
} from '../domain/catalog-values';
import { isCatalogProductType, type ProductType } from '../domain/catalog-types';
import { assertPositiveFactor } from '../domain/quantity';

/**
 * Bodies and query strings of the catalog endpoints (S8-S11).
 *
 * The validation is plain TypeScript instead of `class-validator`, like the
 * identity bodies: no dependency is added and every problem carries the field it
 * belongs to, so the envelope sends the message in `details` and again in
 * `fieldErrors` and the screen places it next to the right input.
 *
 * Two kinds of rejection exist and they are not the same:
 *
 * - a value a **field** owns (an empty name, a bad decimal) answers the Spanish
 *   message of `CATALOG_VALIDATION_MESSAGES` for that field;
 * - a value the contract has **no message** for — a reference that is not an id,
 *   a `soldByWeight` that is not a boolean, an origin that disagrees with the
 *   path — answers `CATALOG_ERROR_MESSAGES.validation`, the neutral text of the
 *   contract, next to the field. Inventing new contract text here would be a
 *   contract change, and this block does not make one.
 *
 * The business never appears in a body: it comes from the session (S5).
 */
interface Issue {
  /** Name of the body or query field, as the request sends it. */
  readonly field: string;
  readonly message: string;
}

/** Messages of the query strings, next to the ones the identity lists use. */
export const CATALOG_QUERY_MESSAGES = {
  cursorInvalid: 'El cursor de la página no es válido.',
} as const;

function reject(issues: readonly Issue[]): void {
  if (issues.length === 0) {
    return;
  }
  const fieldErrors: readonly FieldError[] = issues.map((issue) => ({
    field: issue.field,
    message: issue.message,
  }));
  throw new ApiErrorException(
    400,
    VALIDATION_ERROR,
    [...new Set(issues.map((issue) => issue.message))],
    fieldErrors,
  );
}

/** Records the failure of one field rule, which is where those messages come from. */
function collect(issues: Issue[], run: () => void): void {
  try {
    run();
  } catch (error) {
    if (error instanceof CatalogValidationError) {
      issues.push({ field: error.field, message: error.message });
      return;
    }
    throw error;
  }
}

function source(body: unknown): Record<string, unknown> {
  return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
}

function text(body: Record<string, unknown>, name: string): unknown {
  return body[name];
}

/**
 * A reference to a row of the business: `null` when it is optional and absent,
 * the normalized id otherwise, and an issue when it cannot be an id at all.
 */
function reference(
  body: Record<string, unknown>,
  name: string,
  field: CatalogField,
  issues: Issue[],
  options: { readonly optional: boolean; readonly requiredMessage?: string },
): string | null | undefined {
  const value = body[name];
  if (value === null || value === undefined) {
    if (!options.optional) {
      issues.push({ field, message: options.requiredMessage ?? CATALOG_ERROR_MESSAGES.validation });
      return undefined;
    }
    return null;
  }
  const id = normalizeCatalogUuid(value);
  if (id === undefined) {
    issues.push({ field, message: CATALOG_ERROR_MESSAGES.validation });
    return undefined;
  }
  return id;
}

function boolean(
  body: Record<string, unknown>,
  name: string,
  field: CatalogField,
  issues: Issue[],
): boolean {
  const value = body[name];
  if (typeof value !== 'boolean') {
    issues.push({ field, message: CATALOG_ERROR_MESSAGES.validation });
    return false;
  }
  return value;
}

/** `POST /catalog/categories` (S8). */
export function parseCreateCategoryRequest(body: unknown): CreateCategoryRequest {
  const values = source(body);
  const issues: Issue[] = [];
  let name = '';
  collect(issues, () => {
    name = assertCategoryName(text(values, 'name'));
  });
  // A creation without a parent is a root category; the field is still read as a
  // reference so a malformed one is refused instead of silently becoming a root.
  const parentId = reference(values, 'parentId', 'parentId', issues, { optional: true }) ?? null;
  reject(issues);
  return { name, parentId };
}

/** `PATCH /catalog/categories/:categoryId` (S8): the tree position is sent whole. */
export function parseUpdateCategoryRequest(body: unknown): UpdateCategoryRequest {
  const values = source(body);
  const issues: Issue[] = [];
  let name = '';
  collect(issues, () => {
    name = assertCategoryName(text(values, 'name'));
  });
  if (!('parentId' in values)) {
    // Omitting the parent would move the category to the root by accident.
    issues.push({ field: 'parentId', message: CATALOG_ERROR_MESSAGES.validation });
  }
  const parentId = reference(values, 'parentId', 'parentId', issues, { optional: true }) ?? null;
  reject(issues);
  return { name, parentId };
}

/** `POST /catalog/units` (S9). */
export function parseCreateUnitRequest(body: unknown): CreateUnitRequest {
  return parseUnitBody(body);
}

/** `PATCH /catalog/units/:unitId` (S9): both fields, sent whole. */
export function parseUpdateUnitRequest(body: unknown): UpdateUnitRequest {
  return parseUnitBody(body);
}

function parseUnitBody(body: unknown): CreateUnitRequest {
  const values = source(body);
  const issues: Issue[] = [];
  let name = '';
  let symbol = '';
  collect(issues, () => {
    name = assertUnitName(text(values, 'name'));
  });
  collect(issues, () => {
    symbol = assertUnitSymbol(text(values, 'symbol'));
  });
  reject(issues);
  return { name, symbol };
}

/** `POST /catalog/units/:unitId/conversions` (S9). */
export function parseCreateUnitConversionRequest(body: unknown): CreateUnitConversionRequest {
  const values = source(body);
  const issues: Issue[] = [];
  const fromUnitId = reference(values, 'fromUnitId', 'fromUnitId', issues, { optional: false });
  let toUnitId = reference(values, 'toUnitId', 'toUnitId', issues, { optional: false });
  let factor = '';
  collect(issues, () => {
    factor = assertPositiveFactor(values['factor']);
  });
  if (fromUnitId !== undefined && fromUnitId !== null && toUnitId === fromUnitId) {
    // A conversion from a unit to itself would say one box holds one box.
    issues.push({ field: 'toUnitId', message: CATALOG_VALIDATION_MESSAGES.conversionSameUnit });
    toUnitId = undefined;
  }
  reject(issues);
  return {
    fromUnitId: fromUnitId ?? '',
    toUnitId: toUnitId ?? '',
    factor,
  };
}

/** `PATCH /catalog/units/:unitId/conversions/:conversionId` (S9): only the factor. */
export function parseUpdateUnitConversionRequest(body: unknown): UpdateUnitConversionRequest {
  const values = source(body);
  const issues: Issue[] = [];
  let factor = '';
  collect(issues, () => {
    factor = assertPositiveFactor(values['factor']);
  });
  reject(issues);
  return { factor };
}

/**
 * Kinds of product a request may create in this block (S10). S14 lists
 * `stockable`, `service` and `combo`, but the create path does not carry the kind
 * to the row yet: accepting the other two would store a stockable product under
 * another name. T11 lifts this together with S29 and S32.
 */
const CREATABLE_PRODUCT_TYPES: readonly ProductType[] = ['stockable'];

/** `POST /catalog/products` (S10). */
export function parseCreateProductRequest(body: unknown): CreateProductRequest {
  const values = source(body);
  const { sku, name, categoryId, baseUnitId, soldByWeight } = parseProductBody(values);
  const issues: Issue[] = [];
  let type = '';
  const rawType = text(values, 'type');
  // Two different reasons answer the same message: a kind the contract does not
  // list at all, and one it lists but this block cannot create yet.
  if (
    typeof rawType !== 'string' ||
    !isCatalogProductType(rawType) ||
    !CREATABLE_PRODUCT_TYPES.includes(rawType)
  ) {
    issues.push({ field: 'type', message: CATALOG_VALIDATION_MESSAGES.productTypeInvalid });
  } else {
    type = rawType;
  }
  reject(issues);
  return {
    sku,
    name,
    categoryId,
    baseUnitId,
    type: type as ProductType,
    soldByWeight,
  };
}

/** `PATCH /catalog/products/:productId` (S10): the kind of product is not editable here. */
export function parseUpdateProductRequest(body: unknown): UpdateProductRequest {
  return parseProductBody(source(body));
}

interface ParsedProductBody {
  readonly sku: string;
  readonly name: string;
  readonly categoryId: string | null;
  readonly baseUnitId: string;
  readonly soldByWeight: boolean;
}

function parseProductBody(values: Record<string, unknown>): ParsedProductBody {
  const issues: Issue[] = [];
  let sku = '';
  let name = '';
  collect(issues, () => {
    sku = assertProductSku(text(values, 'sku'));
  });
  collect(issues, () => {
    name = assertProductName(text(values, 'name'));
  });
  const categoryId =
    reference(values, 'categoryId', 'categoryId', issues, { optional: true }) ?? null;
  const baseUnitId =
    reference(values, 'baseUnitId', 'baseUnitId', issues, {
      optional: false,
      requiredMessage: CATALOG_VALIDATION_MESSAGES.productBaseUnitRequired,
    }) ?? '';
  const soldByWeight = boolean(values, 'soldByWeight', 'soldByWeight', issues);
  reject(issues);
  return { sku, name, categoryId, baseUnitId, soldByWeight };
}

/** `POST /catalog/products/:productId/barcodes` (S11, S31). */
export function parseCreateBarcodeRequest(body: unknown): CreateBarcodeRequest {
  const values = source(body);
  const issues: Issue[] = [];
  let code = '';
  collect(issues, () => {
    code = assertBarcodeCode(text(values, 'code'));
  });
  // S31: the code may name a variant of its product. Absent is `null`, and a
  // value that is not an id is refused next to the field like every reference.
  const variantId = reference(values, 'variantId', 'variantId', issues, { optional: true }) ?? null;
  const unitId = reference(values, 'unitId', 'unitId', issues, { optional: true }) ?? null;
  reject(issues);
  return { code, variantId, unitId };
}

/** `GET /catalog/barcodes/lookup?code=…` (S11): the code a scanner reads. */
export function parseBarcodeLookupQuery(query: unknown): string {
  const values = source(query);
  const issues: Issue[] = [];
  let code = '';
  collect(issues, () => {
    code = assertBarcodeCode(values['code']);
  });
  reject(issues);
  return code;
}

export interface ProductListQuery {
  readonly limit: number;
  readonly cursor?: ProductCursor;
}

/**
 * `GET /catalog/products?limit=…&cursor=…` (S10).
 *
 * The page is capped at the contract's maximum, so asking for more rows never
 * turns into an unbounded read, and an unreadable cursor is a `400` — answering
 * an empty page would look like the end of the list.
 */
export function parseProductListQuery(query: unknown): ProductListQuery {
  const values = source(query);
  const rawLimit = typeof values['limit'] === 'string' ? values['limit'].trim() : '';
  const parsed = Number(rawLimit);
  const limit =
    rawLimit !== '' && Number.isInteger(parsed) && parsed >= 1
      ? Math.min(parsed, CATALOG_PAGE_MAX_LIMIT)
      : CATALOG_PAGE_DEFAULT_LIMIT;

  const rawCursor = typeof values['cursor'] === 'string' ? values['cursor'].trim() : '';
  if (rawCursor === '') {
    return { limit };
  }
  const cursor = decodeProductCursor(rawCursor);
  if (cursor === undefined) {
    reject([{ field: 'cursor', message: CATALOG_QUERY_MESSAGES.cursorInvalid }]);
  }
  return { limit, cursor };
}
