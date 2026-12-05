/**
 * Catalog contracts: categories, units and conversions, products, variants,
 * combos and barcodes (S8-S12 and S29-S32 of the catalog specification), plus the
 * paths, the audit events and the target kinds of the price lists of block C3
 * (S35-S39). The price bodies themselves live in `prices.ts`.
 *
 * Shape rules that hold for every type here:
 *
 * - **Quantities and factors are decimal strings, never `number`** (S6, S9).
 *   `numeric` in PostgreSQL and decimal.js in code; a `number` would lose digits
 *   and no shape below has a numeric field that could carry one.
 * - **The business is never part of a body or a response.** It comes from the
 *   session (S5), so a request cannot name it and a row of another business
 *   answers 404.
 * - **Nothing is deleted.** A product, a category, a unit and a barcode are
 *   deactivated and reactivated, so the state travels as a boolean and the
 *   actions are their own endpoints (S8, S10).
 * - Lists are ordered and bounded by `CATALOG_PAGE_DEFAULT_LIMIT` /
 *   `CATALOG_PAGE_MAX_LIMIT`, the same way the audit trail is (S7).
 */

import { API_V1_BASE_PATH } from './identity.js';

/** Paths of the catalog endpoints, relative to the panel's own origin. */
export const CATALOG_PATHS = {
  /** `GET` the category tree and `POST` to create one; needs `viewCatalog` / `manageCatalog`. */
  categories: `${API_V1_BASE_PATH}/catalog/categories`,
  /** `PATCH`: rename and move one category (S8). */
  category: `${API_V1_BASE_PATH}/catalog/categories/:categoryId`,
  /** `POST`: deactivates one category; its products stay where they are (S8). */
  categoryDeactivate: `${API_V1_BASE_PATH}/catalog/categories/:categoryId/deactivate`,
  /** `POST`: reactivates one category. */
  categoryReactivate: `${API_V1_BASE_PATH}/catalog/categories/:categoryId/reactivate`,
  /** `GET` the units of the business and `POST` to create one (S9). */
  units: `${API_V1_BASE_PATH}/catalog/units`,
  /** `PATCH`: name and symbol of one unit. */
  unit: `${API_V1_BASE_PATH}/catalog/units/:unitId`,
  /** `POST`: deactivates one unit; a unit in use is refused (S9). */
  unitDeactivate: `${API_V1_BASE_PATH}/catalog/units/:unitId/deactivate`,
  /** `POST`: reactivates one unit. */
  unitReactivate: `${API_V1_BASE_PATH}/catalog/units/:unitId/reactivate`,
  /** `GET` the conversions that start at one unit and `POST` to add one (S9). */
  unitConversions: `${API_V1_BASE_PATH}/catalog/units/:unitId/conversions`,
  /**
   * `PATCH`: the factor of one conversion, allowed only while no stock or
   * document uses it (S9). There is no `DELETE`: a used conversion is replaced by
   * adding a new one.
   */
  unitConversion: `${API_V1_BASE_PATH}/catalog/units/:unitId/conversions/:conversionId`,
  /** `GET` the products and `POST` to create one (S10). */
  products: `${API_V1_BASE_PATH}/catalog/products`,
  /** `PATCH`: name, SKU, category, base unit and sold-by-weight of one product. */
  product: `${API_V1_BASE_PATH}/catalog/products/:productId`,
  /** `POST`: deactivates one product; it is never deleted (S10). */
  productDeactivate: `${API_V1_BASE_PATH}/catalog/products/:productId/deactivate`,
  /** `POST`: reactivates one product. */
  productReactivate: `${API_V1_BASE_PATH}/catalog/products/:productId/reactivate`,
  /** `GET` the barcodes of one product and `POST` to add one (S11). */
  productBarcodes: `${API_V1_BASE_PATH}/catalog/products/:productId/barcodes`,
  /** `GET` the barcode of one id. */
  barcode: `${API_V1_BASE_PATH}/catalog/barcodes/:barcodeId`,
  /** `POST`: deactivates one barcode (a wrong code is never deleted). */
  barcodeDeactivate: `${API_V1_BASE_PATH}/catalog/barcodes/:barcodeId/deactivate`,
  /**
   * `GET` by code (S11): returns the product and the unit the code stands for.
   * Static route: the API declares it before `barcode`, or `lookup` would be read
   * as an id.
   */
  barcodeLookup: `${API_V1_BASE_PATH}/catalog/barcodes/lookup`,
  /** `GET`: the catalog audit trail of the business (S12), read-only. */
  audit: `${API_V1_BASE_PATH}/catalog/audit`,
  /** `GET` the price lists and `POST` to create one (S35); writes need `managePrices`. */
  priceLists: `${API_V1_BASE_PATH}/catalog/price-lists`,
  /** `PATCH`: renames one price list; its prices and its default flag stay (S35). */
  priceList: `${API_V1_BASE_PATH}/catalog/price-lists/:priceListId`,
  /** `POST`: moves the default flag to one list in one transaction (S35). */
  priceListDefault: `${API_V1_BASE_PATH}/catalog/price-lists/:priceListId/default`,
  /** `POST`: deactivates one list; the default list is refused (S35). */
  priceListDeactivate: `${API_V1_BASE_PATH}/catalog/price-lists/:priceListId/deactivate`,
  /** `POST`: reactivates one list; a list is never deleted (S35). */
  priceListReactivate: `${API_V1_BASE_PATH}/catalog/price-lists/:priceListId/reactivate`,
  /**
   * `GET` the prices of one list and `POST` to set one (S36). A new price closes
   * the open price of the same key; nothing is updated in place (S37).
   */
  prices: `${API_V1_BASE_PATH}/catalog/prices`,
  /** `GET` one price of the session's business (S36). */
  price: `${API_V1_BASE_PATH}/catalog/prices/:priceId`,
  /** `POST`: closes one open price at an instant that is not in the past (S37). */
  priceEnd: `${API_V1_BASE_PATH}/catalog/prices/:priceId/end`,
  /**
   * `GET` the price of a sale at an instant (S38). Static route: the API declares
   * it before `price`, or `resolve` would be read as an id.
   */
  priceResolve: `${API_V1_BASE_PATH}/catalog/prices/resolve`,
} as const;

/** Any path `CATALOG_PATHS` maps to. */
export type CatalogPath = (typeof CATALOG_PATHS)[keyof typeof CATALOG_PATHS];

/** State actions of one category (S8). */
export type CatalogCategoryAction = 'deactivate' | 'reactivate';

/** State actions of one unit (S9). */
export type CatalogUnitAction = 'deactivate' | 'reactivate';

/** State actions of one product (S10). */
export type CatalogProductAction = 'deactivate' | 'reactivate';

/** State actions of one barcode (S11). */
export type CatalogBarcodeAction = 'deactivate';

/**
 * Path of one category, with or without its state action. The id comes from the
 * tree the API returned, so no screen concatenates a path by hand.
 */
export function catalogCategoryPath(categoryId: string, action?: CatalogCategoryAction): string {
  const base = `${API_V1_BASE_PATH}/catalog/categories/${encodeURIComponent(categoryId)}`;
  return action === undefined ? base : `${base}/${action}`;
}

/** Path of one unit, with or without its state action. */
export function catalogUnitPath(unitId: string, action?: CatalogUnitAction): string {
  const base = `${API_V1_BASE_PATH}/catalog/units/${encodeURIComponent(unitId)}`;
  return action === undefined ? base : `${base}/${action}`;
}

/** Path of one product, with or without its state action. */
export function catalogProductPath(productId: string, action?: CatalogProductAction): string {
  const base = `${API_V1_BASE_PATH}/catalog/products/${encodeURIComponent(productId)}`;
  return action === undefined ? base : `${base}/${action}`;
}

/** Path of one barcode, with or without its state action. */
export function catalogBarcodePath(barcodeId: string, action?: CatalogBarcodeAction): string {
  const base = `${API_V1_BASE_PATH}/catalog/barcodes/${encodeURIComponent(barcodeId)}`;
  return action === undefined ? base : `${base}/${action}`;
}

/** State actions of one price list (S35). */
export type CatalogPriceListAction = 'deactivate' | 'reactivate';

/** Action of one price that is its own endpoint (S37). */
export type CatalogPriceAction = 'end';

/** Path of one price list, with or without its state action (S35). */
export function catalogPriceListPath(priceListId: string, action?: CatalogPriceListAction): string {
  const base = `${API_V1_BASE_PATH}/catalog/price-lists/${encodeURIComponent(priceListId)}`;
  return action === undefined ? base : `${base}/${action}`;
}

/** Path that moves the default flag to one list (S35). */
export function catalogPriceListDefaultPath(priceListId: string): string {
  return `${catalogPriceListPath(priceListId)}/default`;
}

/** Path of one price, with or without the action that closes it (S37). */
export function catalogPricePath(priceId: string, action?: CatalogPriceAction): string {
  const base = `${API_V1_BASE_PATH}/catalog/prices/${encodeURIComponent(priceId)}`;
  return action === undefined ? base : `${base}/${action}`;
}

/** The barcodes of one product (S11). */
export function catalogProductBarcodesPath(productId: string): string {
  return `${API_V1_BASE_PATH}/catalog/products/${encodeURIComponent(productId)}/barcodes`;
}

/** The component list of one combo (S32). */
export function catalogProductComboPath(productId: string): string {
  return `${API_V1_BASE_PATH}/catalog/products/${encodeURIComponent(productId)}/combo`;
}

/** The conversions that start at one unit (S9). */
export function catalogUnitConversionsPath(unitId: string): string {
  return `${API_V1_BASE_PATH}/catalog/units/${encodeURIComponent(unitId)}/conversions`;
}

/** Lookup of one code, encoded as a query value (S11). */
export function catalogBarcodeLookupPath(code: string): string {
  return `${API_V1_BASE_PATH}/catalog/barcodes/lookup?code=${encodeURIComponent(code)}`;
}

/**
 * Product kinds of the catalog (S10, S14). `stockable` counts stock, a `service`
 * has none and is always tracked as `none` (S29), and a `combo` has no stock of
 * its own either: it is the list of components of S32.
 *
 * The kind is chosen when the product is created and cannot change afterwards
 * (S14), so it never appears in `UpdateProductRequest`.
 */
export const CATALOG_PRODUCT_TYPES = ['stockable', 'service', 'combo'] as const;

/** One product kind of the closed set above. */
export type CatalogProductType = (typeof CATALOG_PRODUCT_TYPES)[number];

/**
 * How a product is tracked (S10). It is reserved now and set by I1/I2: `lot` for
 * lots with expiry, `serial` for serial numbers or IMEI. The column exists with
 * `none` as its default, so the rest of the catalog does not have to change when
 * tracking arrives.
 */
export const CATALOG_TRACKING_MODES = ['none', 'lot', 'serial'] as const;

/** One tracking mode of the closed set above. */
export type CatalogTrackingMode = (typeof CATALOG_TRACKING_MODES)[number];

/**
 * Every event the catalog audit trail stores (S12), in the order the migration's
 * check constraint lists them. An event is written in the same transaction as the
 * change it describes, with the actor, the target and the old and new values.
 */
export const CATALOG_AUDIT_EVENTS = [
  'category_created',
  'category_renamed',
  'category_moved',
  'category_deactivated',
  'category_reactivated',
  'unit_created',
  'unit_updated',
  'unit_deactivated',
  'unit_reactivated',
  'unit_conversion_created',
  'product_created',
  'product_updated',
  'product_deactivated',
  'product_reactivated',
  'barcode_created',
  'barcode_deactivated',
  /** S30, S33: a variant is created, edited, deactivated and reactivated. */
  'variant_created',
  'variant_updated',
  'variant_deactivated',
  'variant_reactivated',
  /** S32, S33: the components of a combo are replaced as a whole, old and new. */
  'combo_components_replaced',
  /** S16, S39: block C3 records every change of a list and of a price. */
  'price_list_created',
  'price_list_renamed',
  'price_list_default_changed',
  'price_list_deactivated',
  'price_list_reactivated',
  'price_set',
  'price_ended',
] as const;

/** One event name of the closed set above. */
export type CatalogAuditEvent = (typeof CATALOG_AUDIT_EVENTS)[number];

/** What a catalog audit row is about (S12). */
export const CATALOG_AUDIT_TARGET_KINDS = [
  'category',
  'unit',
  'unit_conversion',
  'product',
  'barcode',
  /** S30: one variant of a product. */
  'variant',
  /** S32: the component list of a combo, recorded against the combo product. */
  'combo',
  /** S39: one price list, and one price row of the history. */
  'price_list',
  'price',
] as const;

/** One target kind of the closed set above. */
export type CatalogAuditTargetKind = (typeof CATALOG_AUDIT_TARGET_KINDS)[number];

/**
 * A value an audit row keeps of the old or the new state: a decimal string, a
 * boolean, a name or an id. `number` is absent on purpose — a quantity or a
 * factor is stored as the exact string PostgreSQL held (S6, S9).
 */
export type CatalogAuditValue = string | boolean | null;

/** Old or new state of one target: the fields that changed, never a whole row. */
export type CatalogAuditValues = Readonly<Record<string, CatalogAuditValue>>;

/** One row of the catalog audit trail (S12), newest first. */
export interface CatalogAuditEntry {
  readonly id: string;
  readonly event: CatalogAuditEvent;
  /** Instant of the event, ISO 8601 with timezone. */
  readonly occurredAt: string;
  readonly actorUserId: string;
  readonly targetKind: CatalogAuditTargetKind;
  readonly targetId: string;
  /** Null only for an event that creates the target, which has no previous state. */
  readonly oldValues: CatalogAuditValues | null;
  /** Null only for an event that leaves no state behind (a removal, which cannot happen). */
  readonly newValues: CatalogAuditValues | null;
}

/** Body of `GET /api/v1/catalog/audit`, newest first. */
export interface CatalogAuditListResponse {
  readonly entries: readonly CatalogAuditEntry[];
  /** Opaque: the panel sends it back unchanged; `null` means there is nothing more. */
  readonly nextCursor: string | null;
}

/**
 * Rows per page of every catalog list: 50 unless the request asks for another
 * size, and never more than 200 (S7). Both are part of the contract, so the
 * screen and the API cap the page the same way.
 */
export const CATALOG_PAGE_DEFAULT_LIMIT = 50;
export const CATALOG_PAGE_MAX_LIMIT = 200;

/** One node of the category tree (S8). The tree comes flattened with its parent. */
export interface CategorySummary {
  readonly id: string;
  /** Trimmed, 1 to 80 characters, unique among its siblings ignoring case. */
  readonly name: string;
  /** `null` for a root category; the parent is always of the same business. */
  readonly parentId: string | null;
  /** A deactivated category keeps its products and its children (S8). */
  readonly isActive: boolean;
}

/** Body of `GET /api/v1/catalog/categories`: the whole tree, roots first. */
export interface CategoryListResponse {
  readonly categories: readonly CategorySummary[];
}

/** Result of creating, renaming, moving, deactivating or reactivating one category. */
export interface CategoryResponse {
  readonly category: CategorySummary;
}

/** Body of `POST /api/v1/catalog/categories` (S8). */
export interface CreateCategoryRequest {
  readonly name: string;
  /** `null` creates a root category. */
  readonly parentId: string | null;
}

/**
 * Body of `PATCH /api/v1/catalog/categories/:categoryId`: name and parent sent
 * whole, so the same request says where the category ends up. Moving a category
 * into itself or into one of its descendants answers 409 and changes nothing.
 */
export interface UpdateCategoryRequest {
  readonly name: string;
  readonly parentId: string | null;
}

/** One unit of the business: a base unit or a box, a pound, a kilogram (S9). */
export interface UnitSummary {
  readonly id: string;
  /** Trimmed, 1 to 40 characters, unique per business ignoring case. */
  readonly name: string;
  /** Trimmed, 1 to 10 characters, unique per business ignoring case. */
  readonly symbol: string;
  readonly isActive: boolean;
}

/** Body of `GET /api/v1/catalog/units`. */
export interface UnitListResponse {
  readonly units: readonly UnitSummary[];
}

/** Result of creating, editing, deactivating or reactivating one unit. */
export interface UnitResponse {
  readonly unit: UnitSummary;
}

/** Body of `POST /api/v1/catalog/units`. */
export interface CreateUnitRequest {
  readonly name: string;
  readonly symbol: string;
}

/** Body of `PATCH /api/v1/catalog/units/:unitId`: both fields, sent whole. */
export interface UpdateUnitRequest {
  readonly name: string;
  readonly symbol: string;
}

/**
 * How many units of `toUnit` one `fromUnit` holds (S9): a box of 12 units is
 * `fromUnit = caja`, `toUnit = unidad`, `factor = "12"`.
 *
 * The factor is an exact decimal string and is greater than zero. It cannot be
 * changed once stock or a document uses the conversion; a new conversion is
 * added instead, and the old one stays for history.
 */
export interface UnitConversionSummary {
  readonly id: string;
  readonly fromUnitId: string;
  readonly toUnitId: string;
  readonly factor: string;
}

/** Body of `GET /api/v1/catalog/units/:unitId/conversions`. */
export interface UnitConversionListResponse {
  readonly conversions: readonly UnitConversionSummary[];
}

/** Result of adding one conversion. */
export interface UnitConversionResponse {
  readonly conversion: UnitConversionSummary;
}

/** Body of `POST /api/v1/catalog/units/:unitId/conversions`. */
export interface CreateUnitConversionRequest {
  readonly fromUnitId: string;
  readonly toUnitId: string;
  /** Exact decimal string greater than zero, never a `number` (S9). */
  readonly factor: string;
}

/**
 * Body of `PATCH /api/v1/catalog/units/:unitId/conversions/:conversionId` (S9):
 * only the factor can change, and only while no stock or document uses the
 * conversion. The pair of units is what identifies it, so it cannot change.
 */
export interface UpdateUnitConversionRequest {
  readonly factor: string;
}

/**
 * One product as the list and the form show it (S10).
 *
 * `baseUnit` is the unit stock is counted in; every quantity of the product is
 * stored in it (S9). `soldByWeight` is what allows a decimal quantity, and
 * `trackingMode` is reserved and set by I1/I2.
 */
export interface ProductSummary {
  readonly id: string;
  /** Trimmed, 1 to 40 characters, unique per business ignoring case (S10). */
  readonly sku: string;
  /** Trimmed, 1 to 120 characters. */
  readonly name: string;
  readonly categoryId: string | null;
  readonly baseUnitId: string;
  readonly baseUnit: UnitSummary;
  readonly type: CatalogProductType;
  readonly trackingMode: CatalogTrackingMode;
  readonly soldByWeight: boolean;
  /** A product is never deleted: it is deactivated and can come back (S10). */
  readonly isActive: boolean;
}

/** Body of `GET /api/v1/catalog/products`, ordered by name. */
export interface ProductListResponse {
  readonly products: readonly ProductSummary[];
  /** Opaque: the panel sends it back unchanged; `null` means there is nothing more. */
  readonly nextCursor: string | null;
}

/** Result of creating, editing, deactivating or reactivating one product. */
export interface ProductResponse {
  readonly product: ProductSummary;
}

/**
 * Body of `POST /api/v1/catalog/products` (S10). The tracking mode is reserved
 * and set by I1/I2: absent means `none`, and a service or a combo accepts only
 * `none` (S29, S32).
 */
export interface CreateProductRequest {
  readonly sku: string;
  readonly name: string;
  readonly categoryId: string | null;
  readonly baseUnitId: string;
  readonly type: CatalogProductType;
  readonly soldByWeight: boolean;
  /** Absent means `none`; a service or a combo refuses any other mode (S29). */
  readonly trackingMode?: CatalogTrackingMode;
}

/** Body of `PATCH /api/v1/catalog/products/:productId`: the editable fields, sent whole. */
export interface UpdateProductRequest {
  readonly sku: string;
  readonly name: string;
  readonly categoryId: string | null;
  readonly baseUnitId: string;
  readonly soldByWeight: boolean;
}

/**
 * Attributes of a variant (S30): `{"Talla":"M","Color":"Rojo"}`, 1 to 5 of them,
 * each name and each value trimmed and at most 40 characters.
 *
 * The map is what identifies the variant inside its product: the combination is
 * unique per product ignoring case and ignoring the order of the keys, so
 * `{"Talla":"M","Color":"Rojo"}` and `{"color":"rojo","talla":"m"}` are the
 * same combination and the second one is the 409 of the contract.
 */
export type VariantAttributes = Readonly<Record<string, string>>;

/** Attributes of one variant must number between 1 and this value (S30). */
export const CATALOG_VARIANT_ATTRIBUTES_MAX = 5;

/** Longest name or value of one attribute, after trimming (S30). */
export const CATALOG_VARIANT_ATTRIBUTE_TEXT_MAX_LENGTH = 40;

/**
 * One variant of a stockable product (S30): its own SKU (same namespace as the
 * product SKUs, unique per business ignoring case), a name, the attribute map and
 * an active state. A variant is never deleted: it is deactivated and reactivated.
 */
export interface VariantSummary {
  readonly id: string;
  /** The product it belongs to; variants are refused on a service or a combo. */
  readonly productId: string;
  /** Trimmed, 1 to 40 characters, unique per business ignoring case (S30). */
  readonly sku: string;
  /** Trimmed, 1 to 120 characters, for example `M / Rojo`. */
  readonly name: string;
  /** 1 to 5 trimmed attributes; the combination is unique per product (S30). */
  readonly attributes: VariantAttributes;
  readonly isActive: boolean;
}

/** Body of `GET /api/v1/catalog/products/:productId/variants`. */
export interface VariantListResponse {
  readonly variants: readonly VariantSummary[];
}

/** Result of creating, editing, deactivating or reactivating one variant. */
export interface VariantResponse {
  readonly variant: VariantSummary;
}

/** Body of `POST /api/v1/catalog/products/:productId/variants` (S30). */
export interface CreateVariantRequest {
  readonly sku: string;
  readonly name: string;
  readonly attributes: VariantAttributes;
}

/** Body of `PATCH /api/v1/catalog/products/:productId/variants/:variantId`: sent whole. */
export interface UpdateVariantRequest {
  readonly sku: string;
  readonly name: string;
  readonly attributes: VariantAttributes;
}

/** Most components a combo may have (S32). */
export const CATALOG_COMBO_COMPONENTS_MAX = 50;

/**
 * One component of a combo, as a request names it (S32): a product of the
 * business, optionally one of its variants, and a quantity in the base unit of
 * that product.
 *
 * The quantity is an exact decimal string and greater than zero; it carries
 * decimals only when the component product is sold by weight.
 */
export interface ComboComponentInput {
  readonly productId: string;
  /** `null` when the component product has no variants; required when it has. */
  readonly variantId: string | null;
  readonly quantity: string;
}

/**
 * One component of a combo as the combo view shows it (S32, S33).
 *
 * `name`, `sku` and `isActive` describe what the component names: the variant
 * when it names one, otherwise the product. A deactivated component is reported
 * with `isActive: false` instead of being hidden.
 */
export interface ComboComponentSummary {
  readonly productId: string;
  readonly variantId: string | null;
  /** Exact decimal string greater than zero, in the base unit of the product. */
  readonly quantity: string;
  readonly name: string;
  readonly sku: string;
  readonly isActive: boolean;
}

/** The component list of one combo product (S32), in the order it was sent. */
export interface ComboSummary {
  readonly productId: string;
  readonly components: readonly ComboComponentSummary[];
}

/** Result of replacing the components of one combo. */
export interface ComboResponse {
  readonly combo: ComboSummary;
}

/**
 * Body of the request that replaces the components of a combo (S32): the whole
 * list, in one transaction, audited with the old and the new list. Between 1 and
 * `CATALOG_COMBO_COMPONENTS_MAX` components.
 */
export interface ReplaceComboComponentsRequest {
  readonly components: readonly ComboComponentInput[];
}

/**
 * One barcode of a product (S11). The code is unique per business, and the
 * optional `unitId` is the unit the code stands for: a box code sells a box even
 * though stock is counted in the base unit.
 */
export interface BarcodeSummary {
  readonly id: string;
  /** Trimmed, 1 to 64 characters, unique per business. */
  readonly code: string;
  readonly productId: string;
  /**
   * The variant the code stands for (S31). Required when the product has
   * variants, refused when it has none; `null` for a product without variants.
   */
  readonly variantId: string | null;
  readonly unitId: string | null;
  readonly isActive: boolean;
}

/** Body of `GET /api/v1/catalog/products/:productId/barcodes`. */
export interface BarcodeListResponse {
  readonly barcodes: readonly BarcodeSummary[];
}

/** Result of creating or deactivating one barcode. */
export interface BarcodeResponse {
  readonly barcode: BarcodeSummary;
}

/** Body of `POST /api/v1/catalog/products/:productId/barcodes` (S11, S31). */
export interface CreateBarcodeRequest {
  readonly code: string;
  /**
   * The variant the code stands for (S31): required when the product has
   * variants, refused when it has none, `null` otherwise.
   */
  readonly variantId: string | null;
  /** `null` means the code stands for the base unit of the product. */
  readonly unitId: string | null;
}

/**
 * Body of `GET /api/v1/catalog/barcodes/lookup?code=…` (S11, S31): the product
 * the code belongs to, the variant it stands for (or `null`) and the unit, which
 * is what a sale needs.
 */
export interface BarcodeLookupResponse {
  readonly product: ProductSummary;
  /** `null` when the product has no variants, or the code names none of them. */
  readonly variant: VariantSummary | null;
  readonly unit: UnitSummary | null;
}

/**
 * Envelope code of each catalog failure (S8-S11). The client switches on the
 * code and shows the message next to the field; a code never changes for a given
 * situation.
 */
export const CATALOG_ERROR_CODES = {
  /** 409, `CONFLICT`: the SKU is taken in the business, ignoring case (S10). */
  duplicateSku: 'CONFLICT',
  /** 409, `CONFLICT`: the barcode is taken in the business (S11). */
  duplicateBarcode: 'CONFLICT',
  /** 409, `CONFLICT`: the name is taken among the siblings, ignoring case (S8). */
  duplicateCategoryName: 'CONFLICT',
  /** 409, `CONFLICT`: the move would make a category its own ancestor (S8). */
  categoryCycle: 'CONFLICT',
  /** 409, `CONFLICT`: a conversion that stock or a document uses cannot change (S9). */
  conversionInUse: 'CONFLICT',
  /** 404, `NOT_FOUND`: no such category in the session's business (S8). */
  unknownCategory: 'NOT_FOUND',
  /** 404, `NOT_FOUND`: no such unit in the session's business (S9). */
  unknownUnit: 'NOT_FOUND',
  /** 404, `NOT_FOUND`: no such product in the session's business (S10). */
  unknownProduct: 'NOT_FOUND',
  /** 404, `NOT_FOUND`: no such barcode in the session's business (S11). */
  unknownBarcode: 'NOT_FOUND',
  /** 400, `VALIDATION_ERROR`: a decimal quantity for a product not sold by weight (S10). */
  invalidQuantity: 'VALIDATION_ERROR',
  /** 403, `FORBIDDEN`: the role does not carry `viewCatalog` or `manageCatalog` (S12). */
  forbidden: 'FORBIDDEN',
  /** 400, `VALIDATION_ERROR`: a rejected catalog body, next to its field. */
  validation: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: a service or a combo with a tracking mode (S29, S32). */
  serviceWithTrackingMode: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: variants on a product that is not stockable (S30). */
  variantRequiresStockableProduct: 'VALIDATION_ERROR',
  /** 409, `CONFLICT`: the attribute combination already exists in the product (S30). */
  duplicateVariantCombination: 'CONFLICT',
  /** 404, `NOT_FOUND`: no such variant inside the session's business (S30). */
  unknownVariant: 'NOT_FOUND',
  /** 400, `VALIDATION_ERROR`: the product has variants and the code names none (S31). */
  barcodeVariantRequired: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: the product has no variants and the code names one (S31). */
  barcodeVariantNotAllowed: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: a combo without components (S32). */
  comboComponentsRequired: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: more than 50 components (S32). */
  comboComponentsTooMany: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: a combo inside a combo (S32). */
  comboNesting: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: a combo that contains itself (S32). */
  comboSelfReference: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: a component of a product that has variants names none (S32). */
  componentVariantRequired: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: a component names a variant of a product without any (S32). */
  componentVariantNotAllowed: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: the same product and variant twice in one combo (S32). */
  duplicateComboComponent: 'VALIDATION_ERROR',
  /** 409, `CONFLICT`: a product that is not a combo has no component list (S32). */
  notAComboProduct: 'CONFLICT',
  /** 409, `CONFLICT`: the kind of a product is chosen at creation and never changes (S14). */
  productTypeChange: 'CONFLICT',
  /** 400, `VALIDATION_ERROR`: a service or a combo barcode names another unit (S29). */
  barcodeUnitNotAllowed: 'VALIDATION_ERROR',
  /** 409, `CONFLICT`: the first variant of a product that still has a code without one (S31). */
  variantlessBarcode: 'CONFLICT',
  /** 409, `CONFLICT`: the first variant of a product a combo uses without a variant (S32). */
  variantlessComboComponent: 'CONFLICT',
  /** 409, `CONFLICT`: it stops being sold by weight while a combo holds a fractional amount (S32). */
  fractionalComboQuantity: 'CONFLICT',
  /**
   * 409, `CONFLICT`: the product already holds stock, so its base unit and its
   * weight rule are frozen (S23, the guard the inventory module answers).
   */
  productHasStock: 'CONFLICT',
} as const;

/** Any code `CATALOG_ERROR_CODES` maps to. */
export type CatalogErrorCode = (typeof CATALOG_ERROR_CODES)[keyof typeof CATALOG_ERROR_CODES];

/**
 * Spanish messages whose exact wording is part of the contract, so the API and
 * the screens cannot drift apart (S8-S11). Each failure has its own text: two
 * failures sharing one message could not be told apart by a person.
 */
export const CATALOG_ERROR_MESSAGES = {
  duplicateSku: 'Ya existe un producto con ese SKU.',
  duplicateBarcode: 'Ese código de barras ya está en uso.',
  duplicateCategoryName: 'Ya existe una categoría con ese nombre.',
  categoryCycle: 'No puedes mover una categoría dentro de sí misma ni de una de sus subcategorías.',
  conversionInUse: 'Esa conversión ya está en uso; para cambiarla agrega una conversión nueva.',
  unknownCategory: 'La categoría no existe.',
  unknownUnit: 'La unidad no existe.',
  unknownProduct: 'El producto no existe.',
  unknownBarcode: 'El código de barras no existe.',
  /** S10: only a product sold by weight accepts a decimal quantity. */
  invalidQuantity: 'Solo los productos que se venden por peso admiten cantidades decimales.',
  forbidden: 'No tienes permiso para realizar esta acción.',
  validation: 'Revisa los datos del formulario.',
  serviceWithTrackingMode: 'Un servicio o un combo no se rastrean por lote ni por número de serie.',
  variantRequiresStockableProduct: 'Solo un producto almacenable puede tener variantes.',
  duplicateVariantCombination: 'Ya existe una variante con esa combinación de atributos.',
  unknownVariant: 'La variante no existe.',
  barcodeVariantRequired: 'Ese producto tiene variantes: el código de barras debe indicar una.',
  barcodeVariantNotAllowed:
    'Ese producto no tiene variantes: el código de barras no puede indicar una.',
  comboComponentsRequired: 'El combo necesita al menos un componente.',
  comboComponentsTooMany: 'Un combo no puede tener más de 50 componentes.',
  comboNesting: 'Un combo no puede contener otro combo.',
  comboSelfReference: 'Un combo no puede contenerse a sí mismo.',
  componentVariantRequired: 'Ese producto tiene variantes: el componente debe indicar una.',
  componentVariantNotAllowed:
    'Ese producto no tiene variantes: el componente no puede indicar una.',
  duplicateComboComponent: 'Ese producto y esa variante ya están en el combo.',
  notAComboProduct: 'Ese producto no es un combo.',
  productTypeChange: 'El tipo de producto no se puede cambiar.',
  barcodeUnitNotAllowed:
    'Un servicio o un combo solo admiten su unidad base en el código de barras.',
  variantlessBarcode: 'Desactive primero los códigos de barras sin variante de este producto.',
  variantlessComboComponent: 'Este producto es componente de un combo sin variante.',
  fractionalComboQuantity:
    'No puedes dejar de vender por peso: un combo usa una cantidad con decimales de este producto.',
  productHasStock:
    'No puedes cambiar la unidad base ni dejar de vender por peso un producto que ya tiene existencias.',
} as const;

/**
 * Messages of a rejected catalog body (HTTP 400, `VALIDATION_ERROR`). The form
 * shows each one next to its input through `CATALOG_VALIDATION_FIELD_BY_MESSAGE`.
 */
export const CATALOG_VALIDATION_MESSAGES = {
  categoryNameRequired: 'El nombre de la categoría es obligatorio.',
  categoryNameTooLong: 'El nombre de la categoría no puede superar los 80 caracteres.',
  categoryNameInvalid: 'El nombre de la categoría contiene caracteres no válidos.',
  unitNameRequired: 'El nombre de la unidad es obligatorio.',
  unitNameTooLong: 'El nombre de la unidad no puede superar los 40 caracteres.',
  unitNameInvalid: 'El nombre de la unidad contiene caracteres no válidos.',
  unitSymbolRequired: 'El símbolo de la unidad es obligatorio.',
  unitSymbolTooLong: 'El símbolo de la unidad no puede superar los 10 caracteres.',
  unitSymbolInvalid: 'El símbolo de la unidad contiene caracteres no válidos.',
  conversionFactorRequired: 'El factor de la conversión es obligatorio.',
  conversionFactorInvalid: 'El factor debe ser un número decimal mayor que cero.',
  conversionFactorScale: 'El factor no puede tener más de 8 decimales.',
  conversionSameUnit: 'La unidad de origen y la de destino deben ser distintas.',
  productSkuRequired: 'El SKU es obligatorio.',
  productSkuTooLong: 'El SKU no puede superar los 40 caracteres.',
  productSkuInvalid: 'El SKU solo admite letras, números, punto, guion y guion bajo.',
  productNameRequired: 'El nombre del producto es obligatorio.',
  productNameTooLong: 'El nombre del producto no puede superar los 120 caracteres.',
  productNameInvalid: 'El nombre del producto contiene caracteres no válidos.',
  productTypeInvalid: 'El tipo de producto seleccionado no es válido.',
  productBaseUnitRequired: 'La unidad base es obligatoria.',
  trackingModeInvalid: 'El modo de seguimiento seleccionado no es válido.',
  variantNameRequired: 'El nombre de la variante es obligatorio.',
  variantNameTooLong: 'El nombre de la variante no puede superar los 120 caracteres.',
  variantNameInvalid: 'El nombre de la variante contiene caracteres no válidos.',
  variantAttributesInvalid: 'Los atributos de la variante no tienen un formato válido.',
  variantAttributesRequired: 'La variante necesita al menos un atributo.',
  variantAttributesTooMany: 'Una variante no puede tener más de 5 atributos.',
  variantAttributeNameRequired: 'El nombre del atributo es obligatorio.',
  variantAttributeNameTooLong: 'El nombre del atributo no puede superar los 40 caracteres.',
  variantAttributeValueRequired: 'El valor del atributo es obligatorio.',
  variantAttributeValueTooLong: 'El valor del atributo no puede superar los 40 caracteres.',
  variantAttributeInvalid: 'El atributo contiene caracteres no válidos.',
  variantAttributeDuplicate: 'El atributo está repetido.',
  barcodeCodeRequired: 'El código de barras es obligatorio.',
  barcodeCodeTooLong: 'El código de barras no puede superar los 64 caracteres.',
  barcodeCodeInvalid: 'El código de barras contiene caracteres no válidos.',
  /** Same text as `CATALOG_ERROR_MESSAGES.invalidQuantity`, next to the field. */
  quantityDecimalNotAllowed:
    'Solo los productos que se venden por peso admiten cantidades decimales.',
  quantityScale: 'La cantidad no puede tener más de 4 decimales.',
  quantityNotPositive: 'La cantidad debe ser mayor que cero.',
} as const;

/** Field of a catalog body a message belongs to. */
export type CatalogField =
  | 'name'
  | 'parentId'
  | 'symbol'
  | 'factor'
  | 'fromUnitId'
  | 'toUnitId'
  | 'sku'
  | 'type'
  | 'baseUnitId'
  | 'categoryId'
  | 'soldByWeight'
  | 'code'
  | 'unitId'
  | 'quantity'
  | 'attributes'
  | 'variantId'
  | 'components'
  | 'trackingMode'
  // Block C3: the inputs of a price list and of a price (S35, S36).
  | 'amount'
  | 'currency'
  | 'validFrom'
  | 'validTo'
  | 'priceListId'
  | 'priceId'
  /** S36: the product a price names, a reference of its own in the body. */
  | 'productId'
  /** S38: the instant a resolution asks for, a query parameter of its own. */
  | 'at';

/**
 * Every catalog validation message, mapped to the input that produced it. A
 * message missing here has no field to be shown next to.
 */
export const CATALOG_VALIDATION_FIELD_BY_MESSAGE: Readonly<Record<string, CatalogField>> = {
  [CATALOG_VALIDATION_MESSAGES.categoryNameRequired]: 'name',
  [CATALOG_VALIDATION_MESSAGES.categoryNameTooLong]: 'name',
  [CATALOG_VALIDATION_MESSAGES.categoryNameInvalid]: 'name',
  [CATALOG_VALIDATION_MESSAGES.unitNameRequired]: 'name',
  [CATALOG_VALIDATION_MESSAGES.unitNameTooLong]: 'name',
  [CATALOG_VALIDATION_MESSAGES.unitNameInvalid]: 'name',
  [CATALOG_VALIDATION_MESSAGES.unitSymbolRequired]: 'symbol',
  [CATALOG_VALIDATION_MESSAGES.unitSymbolTooLong]: 'symbol',
  [CATALOG_VALIDATION_MESSAGES.unitSymbolInvalid]: 'symbol',
  [CATALOG_VALIDATION_MESSAGES.conversionFactorRequired]: 'factor',
  [CATALOG_VALIDATION_MESSAGES.conversionFactorInvalid]: 'factor',
  [CATALOG_VALIDATION_MESSAGES.conversionFactorScale]: 'factor',
  [CATALOG_VALIDATION_MESSAGES.conversionSameUnit]: 'toUnitId',
  [CATALOG_VALIDATION_MESSAGES.productSkuRequired]: 'sku',
  [CATALOG_VALIDATION_MESSAGES.productSkuTooLong]: 'sku',
  [CATALOG_VALIDATION_MESSAGES.productSkuInvalid]: 'sku',
  [CATALOG_VALIDATION_MESSAGES.productNameRequired]: 'name',
  [CATALOG_VALIDATION_MESSAGES.productNameTooLong]: 'name',
  [CATALOG_VALIDATION_MESSAGES.productNameInvalid]: 'name',
  [CATALOG_VALIDATION_MESSAGES.productTypeInvalid]: 'type',
  [CATALOG_VALIDATION_MESSAGES.productBaseUnitRequired]: 'baseUnitId',
  [CATALOG_VALIDATION_MESSAGES.trackingModeInvalid]: 'trackingMode',
  [CATALOG_VALIDATION_MESSAGES.barcodeCodeRequired]: 'code',
  [CATALOG_VALIDATION_MESSAGES.barcodeCodeTooLong]: 'code',
  [CATALOG_VALIDATION_MESSAGES.barcodeCodeInvalid]: 'code',
  [CATALOG_VALIDATION_MESSAGES.quantityDecimalNotAllowed]: 'quantity',
  [CATALOG_VALIDATION_MESSAGES.quantityScale]: 'quantity',
  [CATALOG_VALIDATION_MESSAGES.quantityNotPositive]: 'quantity',
  [CATALOG_VALIDATION_MESSAGES.variantNameRequired]: 'name',
  [CATALOG_VALIDATION_MESSAGES.variantNameTooLong]: 'name',
  [CATALOG_VALIDATION_MESSAGES.variantNameInvalid]: 'name',
  [CATALOG_VALIDATION_MESSAGES.variantAttributesInvalid]: 'attributes',
  [CATALOG_VALIDATION_MESSAGES.variantAttributesRequired]: 'attributes',
  [CATALOG_VALIDATION_MESSAGES.variantAttributesTooMany]: 'attributes',
  [CATALOG_VALIDATION_MESSAGES.variantAttributeNameRequired]: 'attributes',
  [CATALOG_VALIDATION_MESSAGES.variantAttributeNameTooLong]: 'attributes',
  [CATALOG_VALIDATION_MESSAGES.variantAttributeValueRequired]: 'attributes',
  [CATALOG_VALIDATION_MESSAGES.variantAttributeValueTooLong]: 'attributes',
  [CATALOG_VALIDATION_MESSAGES.variantAttributeInvalid]: 'attributes',
  [CATALOG_VALIDATION_MESSAGES.variantAttributeDuplicate]: 'attributes',
  // The duplicates are 409s, not validation errors, and they still belong next
  // to the field that produced them (S8-S11).
  [CATALOG_ERROR_MESSAGES.duplicateSku]: 'sku',
  [CATALOG_ERROR_MESSAGES.duplicateBarcode]: 'code',
  [CATALOG_ERROR_MESSAGES.duplicateCategoryName]: 'name',
  // S14 and S29-S32: the C2 refusals, next to the input that caused each one.
  [CATALOG_ERROR_MESSAGES.serviceWithTrackingMode]: 'trackingMode',
  [CATALOG_ERROR_MESSAGES.variantRequiresStockableProduct]: 'type',
  [CATALOG_ERROR_MESSAGES.productTypeChange]: 'type',
  [CATALOG_ERROR_MESSAGES.duplicateVariantCombination]: 'attributes',
  [CATALOG_ERROR_MESSAGES.unknownVariant]: 'variantId',
  [CATALOG_ERROR_MESSAGES.barcodeVariantRequired]: 'variantId',
  [CATALOG_ERROR_MESSAGES.barcodeVariantNotAllowed]: 'variantId',
  [CATALOG_ERROR_MESSAGES.comboComponentsRequired]: 'components',
  [CATALOG_ERROR_MESSAGES.comboComponentsTooMany]: 'components',
  [CATALOG_ERROR_MESSAGES.comboNesting]: 'components',
  [CATALOG_ERROR_MESSAGES.comboSelfReference]: 'components',
  [CATALOG_ERROR_MESSAGES.componentVariantRequired]: 'components',
  [CATALOG_ERROR_MESSAGES.componentVariantNotAllowed]: 'components',
  [CATALOG_ERROR_MESSAGES.duplicateComboComponent]: 'components',
  [CATALOG_ERROR_MESSAGES.notAComboProduct]: 'components',
  [CATALOG_ERROR_MESSAGES.barcodeUnitNotAllowed]: 'unitId',
  // S23: stock freezes the base unit and the weight rule of a product; the message
  // travels next to the base unit and the service picks the field it refused.
  [CATALOG_ERROR_MESSAGES.productHasStock]: 'baseUnitId',
};
