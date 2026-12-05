import {
  CATALOG_ERROR_MESSAGES,
  CATALOG_PAGE_DEFAULT_LIMIT,
  CATALOG_PAGE_MAX_LIMIT,
  CATALOG_VALIDATION_MESSAGES,
  PRICE_VALIDATION_MESSAGES,
  type CatalogField,
  type CreateBarcodeRequest,
  type CreateCategoryRequest,
  type CreatePriceListRequest,
  type CreatePriceRequest,
  type CreateProductRequest,
  type CreateUnitConversionRequest,
  type CreateUnitRequest,
  type CreateVariantRequest,
  type EndPriceRequest,
  type FieldError,
  type RenamePriceListRequest,
  type UpdateCategoryRequest,
  type UpdateProductRequest,
  type UpdateUnitConversionRequest,
  type UpdateUnitRequest,
  type UpdateVariantRequest,
} from '@mipyme-os/contracts';
import { ApiErrorException } from '../../../platform/http/api-error.exception';
import { VALIDATION_ERROR } from '../../../platform/http/error-envelope';
import type { ComboComponentBody, ReplaceComboComponentsBody } from '../application/combo.service';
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
import {
  isCatalogProductType,
  isCatalogTrackingMode,
  type ProductType,
  type TrackingMode,
} from '../domain/catalog-types';
import { assertPositiveFactor } from '../domain/quantity';
import { assertVariantName, assertVariantSku, normalizeVariantAttributes } from '../domain/variant';
import { assertPriceListName } from '../domain/price-list';
import { assertPriceAmount, assertPriceCurrency, parsePriceInstant } from '../domain/price';
import { InvalidPriceAmountError, InvalidPriceCurrencyError } from '../domain/price-errors';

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
 * `POST /catalog/products` (S10, S14): the kind is one of the three the contract
 * lists. A `combo` is created here with no components yet; T11b replaces them.
 */
export function parseCreateProductRequest(body: unknown): CreateProductRequest {
  const values = source(body);
  const { sku, name, categoryId, baseUnitId, soldByWeight } = parseProductBody(values);
  const issues: Issue[] = [];
  let type = '';
  const rawType = text(values, 'type');
  if (typeof rawType !== 'string' || !isCatalogProductType(rawType)) {
    issues.push({ field: 'type', message: CATALOG_VALIDATION_MESSAGES.productTypeInvalid });
  } else {
    type = rawType;
  }
  // S29: the reserved tracking mode is absent or one of the closed set. It is
  // carried to the use case, which refuses a mode the kind cannot have.
  let trackingMode: TrackingMode | undefined;
  if ('trackingMode' in values) {
    const rawTrackingMode = text(values, 'trackingMode');
    if (typeof rawTrackingMode !== 'string' || !isCatalogTrackingMode(rawTrackingMode)) {
      issues.push({
        field: 'trackingMode',
        message: CATALOG_VALIDATION_MESSAGES.trackingModeInvalid,
      });
    } else {
      trackingMode = rawTrackingMode;
    }
  }
  reject(issues);
  return {
    sku,
    name,
    categoryId,
    baseUnitId,
    type: type as ProductType,
    soldByWeight,
    ...(trackingMode === undefined ? {} : { trackingMode }),
  };
}

/**
 * The body of an edit: the editable fields, sent whole (S10).
 *
 * The kind is **not** editable (S14). It is read when the body names one, only so
 * the use case can refuse the change with the `409` of the contract instead of
 * ignoring a field the client sent; `UpdateProductRequest` does not carry it.
 */
export interface UpdateProductBody extends UpdateProductRequest {
  readonly type?: ProductType;
}

export function parseUpdateProductRequest(body: unknown): UpdateProductBody {
  const values = source(body);
  const parsed = parseProductBody(values);
  if (!('type' in values)) {
    return parsed;
  }
  const issues: Issue[] = [];
  let type: ProductType | undefined;
  const rawType = text(values, 'type');
  if (typeof rawType !== 'string' || !isCatalogProductType(rawType)) {
    issues.push({ field: 'type', message: CATALOG_VALIDATION_MESSAGES.productTypeInvalid });
  } else {
    type = rawType;
  }
  reject(issues);
  return type === undefined ? parsed : { ...parsed, type };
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

/**
 * `POST /catalog/price-lists` (S35): the name is trimmed and bounded by the domain,
 * because it is the value the case-insensitive unique index of the business holds.
 */
export function parseCreatePriceListRequest(body: unknown): CreatePriceListRequest {
  return { name: parsePriceListName(body) };
}

/** `PATCH /catalog/price-lists/:priceListId` (S35): only the name travels. */
export function parseRenamePriceListRequest(body: unknown): RenamePriceListRequest {
  return { name: parsePriceListName(body) };
}

function parsePriceListName(body: unknown): string {
  const values = source(body);
  const issues: Issue[] = [];
  let name = '';
  collect(issues, () => {
    name = assertPriceListName(text(values, 'name'));
  });
  reject(issues);
  return name;
}

/**
 * `POST /catalog/prices` (S36, S37).
 *
 * The shape is checked here and the rules that need stored rows — the unit
 * conversion, the variant of the product, the open price of the key — stay in the
 * use case. The amount and the currency go through the domain parser, so the form
 * gets the Spanish message of the contract next to `amount` or `currency` instead
 * of one neutral sentence for the whole body.
 */
export function parseCreatePriceRequest(body: unknown): CreatePriceRequest {
  const values = source(body);
  const issues: Issue[] = [];
  const priceListId =
    reference(values, 'priceListId', 'priceListId', issues, { optional: false }) ?? '';
  const productId = reference(values, 'productId', 'productId', issues, { optional: false }) ?? '';
  const variantId = reference(values, 'variantId', 'variantId', issues, { optional: true }) ?? null;
  const unitId = reference(values, 'unitId', 'unitId', issues, { optional: false }) ?? '';
  const { amount, currency } = priceAmountOf(values, issues);
  const validFrom = priceInstantOf(values, 'validFrom', issues, true) ?? '';
  const validTo = priceInstantOf(values, 'validTo', issues, false);

  reject(issues);
  return { priceListId, productId, variantId, unitId, currency, amount, validFrom, validTo };
}

/** `POST /catalog/prices/:priceId/end` (S37): the instant the price stops. */
export function parseEndPriceRequest(body: unknown): EndPriceRequest {
  const values = source(body);
  const issues: Issue[] = [];
  const validTo = priceInstantOf(values, 'validTo', issues, true) ?? '';
  reject(issues);
  return { validTo };
}

/** Filters of `GET /catalog/prices?priceListId=…` (S36, S37). */
export interface PriceListQueryValues {
  readonly priceListId: string;
  readonly productId?: string;
  readonly variantId?: string;
  readonly at?: Date;
  readonly limit: number;
}

/**
 * `GET /catalog/prices?priceListId=…&productId=…&variantId=…&at=…&limit=…` (S36).
 *
 * The list is required: a page of every price of the business would be neither
 * bounded nor useful to a screen. The limit is capped like the product page, and an
 * unreadable instant is a `400` — answering the whole history instead would look
 * like an empty period.
 */
export function parsePriceListQuery(query: unknown): PriceListQueryValues {
  const values = source(query);
  const issues: Issue[] = [];
  const priceListId =
    reference(values, 'priceListId', 'priceListId', issues, { optional: false }) ?? '';
  const productId = reference(values, 'productId', 'productId', issues, { optional: true });
  const variantId = reference(values, 'variantId', 'variantId', issues, { optional: true });
  const at = queryInstantOf(values, issues);
  const limit = limitOf(values);
  reject(issues);
  return {
    priceListId,
    limit,
    ...(productId === null || productId === undefined ? {} : { productId }),
    ...(variantId === null || variantId === undefined ? {} : { variantId }),
    ...(at === undefined ? {} : { at }),
  };
}

/**
 * `GET /catalog/prices/resolve?…` (S38): what a sale asks for.
 *
 * The product, the unit and the currency are required; the variant, the instant and
 * the list are optional, and an absent instant means "now" and an absent list means
 * "the default list" — the use case decides both, so no clock is read here.
 */
export interface PriceResolutionQueryValues {
  readonly productId: string;
  readonly variantId: string | null;
  readonly unitId: string;
  readonly currency: string;
  /** Absent means the clock instant (S38). */
  readonly at?: string;
  /** Absent or `null` means the default list (S35, S38). */
  readonly priceListId: string | null;
}

export function parsePriceResolutionQuery(query: unknown): PriceResolutionQueryValues {
  const values = source(query);
  const issues: Issue[] = [];
  const productId = reference(values, 'productId', 'productId', issues, { optional: false }) ?? '';
  const variantId = reference(values, 'variantId', 'variantId', issues, { optional: true });
  const unitId = reference(values, 'unitId', 'unitId', issues, { optional: false }) ?? '';
  const priceListId = reference(values, 'priceListId', 'priceListId', issues, { optional: true });
  const at = queryInstantOf(values, issues);
  const currency = currencyOf(values, issues);
  reject(issues);
  return {
    productId,
    unitId,
    currency,
    at: at === undefined ? undefined : at.toISOString(),
    variantId: variantId ?? null,
    priceListId: priceListId ?? null,
  };
}

/** The amount and the currency of a price body, through the domain (S36). */
function priceAmountOf(
  values: Record<string, unknown>,
  issues: Issue[],
): { readonly amount: string; readonly currency: string } {
  let currency = '';
  try {
    currency = assertPriceCurrency(values['currency']);
  } catch (error) {
    if (error instanceof InvalidPriceCurrencyError) {
      issues.push({ field: 'currency', message: error.message });
    } else {
      throw error;
    }
  }

  const rawAmount = values['amount'];
  if (rawAmount === undefined || rawAmount === null || rawAmount === '') {
    issues.push({ field: 'amount', message: PRICE_VALIDATION_MESSAGES.priceAmountRequired });
    return { amount: '', currency };
  }
  if (currency === '') {
    // A missing amount was answered above; a broken currency is the one the person
    // has to fix first anyway, and an amount cannot be judged without it.
    return { amount: '', currency };
  }
  try {
    return { amount: assertPriceAmount({ amount: rawAmount, currency }).amount, currency };
  } catch (error) {
    if (error instanceof InvalidPriceAmountError) {
      issues.push({ field: 'amount', message: error.message });
      return { amount: '', currency };
    }
    if (error instanceof InvalidPriceCurrencyError) {
      issues.push({ field: 'currency', message: error.message });
      return { amount: '', currency };
    }
    throw error;
  }
}

/** The currency of the resolution query, through the domain (S36). */
function currencyOf(values: Record<string, unknown>, issues: Issue[]): string {
  try {
    return assertPriceCurrency(values['currency']);
  } catch (error) {
    if (error instanceof InvalidPriceCurrencyError) {
      issues.push({ field: 'currency', message: error.message });
      return '';
    }
    throw error;
  }
}

/** The instant of a price body, as the string the use case parses (S36, S37). */
function priceInstantOf(
  values: Record<string, unknown>,
  name: 'validFrom' | 'validTo',
  issues: Issue[],
  required: boolean,
): string | null {
  const raw = values[name];
  if (raw === undefined || raw === null) {
    if (required) {
      issues.push({
        field: name,
        message:
          name === 'validFrom'
            ? PRICE_VALIDATION_MESSAGES.priceValidFromRequired
            : PRICE_VALIDATION_MESSAGES.priceValidToInvalid,
      });
    }
    return null;
  }
  collect(issues, () => {
    parsePriceInstant(raw, name);
  });
  return typeof raw === 'string' ? raw.trim() : '';
}

/** The optional `at` of a read (S38): absent means the clock decides. */
function queryInstantOf(values: Record<string, unknown>, issues: Issue[]): Date | undefined {
  const raw = values['at'];
  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }
  let instant: Date | undefined;
  collect(issues, () => {
    instant = parsePriceInstant(raw, 'at');
  });
  return instant;
}

/** The page size of a price read, capped like the product page (S36). */
function limitOf(values: Record<string, unknown>): number {
  const rawLimit = typeof values['limit'] === 'string' ? values['limit'].trim() : '';
  const parsed = Number(rawLimit);
  return rawLimit !== '' && Number.isInteger(parsed) && parsed >= 1
    ? Math.min(parsed, CATALOG_PAGE_MAX_LIMIT)
    : CATALOG_PAGE_DEFAULT_LIMIT;
}

/** `POST /catalog/products/:productId/variants` (S30). */
export function parseCreateVariantRequest(body: unknown): CreateVariantRequest {
  return parseVariantBody(body);
}

/** `PATCH /catalog/variants/:variantId` (S30): both fields, sent whole. */
export function parseUpdateVariantRequest(body: unknown): UpdateVariantRequest {
  return parseVariantBody(body);
}

/**
 * The body of a variant: its own SKU (same rules and namespace as a product SKU),
 * its name and the attribute map.
 *
 * The map is validated and trimmed here as well as in the use case, like the SKU
 * and the name of a product: the form gets the Spanish message next to the
 * `attributes` input instead of one neutral sentence for the whole body.
 */
function parseVariantBody(body: unknown): CreateVariantRequest {
  const values = source(body);
  const issues: Issue[] = [];
  let sku = '';
  let name = '';
  let attributes: Record<string, string> = {};
  collect(issues, () => {
    sku = assertVariantSku(text(values, 'sku'));
  });
  collect(issues, () => {
    name = assertVariantName(text(values, 'name'));
  });
  collect(issues, () => {
    attributes = { ...normalizeVariantAttributes(values['attributes']) };
  });
  reject(issues);
  return { sku, name, attributes };
}

/**
 * `PUT /catalog/products/:productId/combo` (S32): the whole list of components,
 * sent at once.
 *
 * The shape is checked here — the list, the id of each component product and the
 * optional id of its variant — while the rules that need the stored rows stay in
 * the use case: whether the product may be a component, whether it has to name a
 * variant, and whether the quantity may have decimals. A missing list is an empty
 * one, which the use case refuses with the message S32 has for it.
 */
export function parseReplaceComboComponentsRequest(body: unknown): ReplaceComboComponentsBody {
  const values = source(body);
  const issues: Issue[] = [];
  const rawComponents = values['components'];
  const components: ComboComponentBody[] = [];

  if (rawComponents !== undefined && rawComponents !== null) {
    if (!Array.isArray(rawComponents)) {
      issues.push({ field: 'components', message: CATALOG_ERROR_MESSAGES.validation });
    } else {
      for (const entry of rawComponents) {
        const component = source(entry);
        const productId = reference(component, 'productId', 'components', issues, {
          optional: false,
        });
        const variantId =
          reference(component, 'variantId', 'components', issues, { optional: true }) ?? null;
        components.push({
          productId: productId ?? '',
          variantId,
          // The quantity travels as the body carried it: the only rule it has
          // depends on the component product (S32).
          quantity: component['quantity'],
        });
      }
    }
  }

  reject(issues);
  return { components };
}
