/**
 * Inventory contracts: warehouses, stock balances, FIFO layers, kardex, stock
 * documents and the negative-stock setting (S17-S25 of the catalog specification).
 *
 * Shape rules that hold for every type here:
 *
 * - **A quantity and a cost travel as exact decimal strings, never a `number`**
 *   (S6, S18, S19). A quantity is `numeric(18,4)` in the base unit of the product
 *   and a cost is `numeric(24,8)` in the currency of its layer, so the string is
 *   what PostgreSQL stores and a `number` would lose digits before it arrives.
 * - **An instant is an ISO 8601 string with timezone**, so a kardex row, a layer
 *   and a document have an unambiguous instant and no shape can carry a local
 *   date that means different things in two machines (S18, S19, S21).
 * - **The business is never part of a body or a response** (S7): it comes from the
 *   session, so an id of another business answers 404.
 * - **Nothing is deleted**: a warehouse is deactivated and reactivated, and a
 *   document is never edited nor removed — a mistake is corrected by a `reversal`
 *   (S17, S21).
 * - **The signed quantity of a kardex row says the direction**: every request
 *   sends positive quantities and the document type decides the sign (S21).
 * - **Permissions are not in this file**: every read needs `viewInventory`, every
 *   write `manageInventory`, and the setting `manageInventorySettings` (S24). The
 *   matrix lives in `identity.ts`.
 */

import { API_V1_BASE_PATH } from './identity.js';

/** Paths of the inventory endpoints, relative to the panel's own origin. */
export const INVENTORY_PATHS = {
  /** `GET` the warehouses of the business and `POST` to create one (S17). */
  warehouses: `${API_V1_BASE_PATH}/inventory/warehouses`,
  /** `PATCH`: renames one warehouse; it is never deleted (S17). */
  warehouse: `${API_V1_BASE_PATH}/inventory/warehouses/:warehouseId`,
  /** `POST`: moves the single default flag to one warehouse in one transaction (S17). */
  warehouseDefault: `${API_V1_BASE_PATH}/inventory/warehouses/:warehouseId/default`,
  /** `POST`: deactivates one warehouse; one that still holds stock is refused (S17). */
  warehouseDeactivate: `${API_V1_BASE_PATH}/inventory/warehouses/:warehouseId/deactivate`,
  /** `POST`: reactivates one warehouse. */
  warehouseReactivate: `${API_V1_BASE_PATH}/inventory/warehouses/:warehouseId/reactivate`,
  /** `GET` the cached stock balance per (warehouse, product, variant) (S18). */
  balances: `${API_V1_BASE_PATH}/inventory/balances`,
  /** `GET` the kardex of the business, newest first (S18). */
  kardex: `${API_V1_BASE_PATH}/inventory/kardex`,
  /** `GET` the FIFO layers of one stock key, oldest first (S19). */
  layers: `${API_V1_BASE_PATH}/inventory/layers`,
  /** `GET` the stock documents and `POST` to post one (S21). */
  documents: `${API_V1_BASE_PATH}/inventory/documents`,
  /** `GET` one document with its lines (S21). */
  document: `${API_V1_BASE_PATH}/inventory/documents/:documentId`,
  /** `POST`: posts the inverse document; a document is reversed at most once (S21). */
  documentReversal: `${API_V1_BASE_PATH}/inventory/documents/:documentId/reversal`,
  /** `GET` the settings of the business and `PATCH` `allow_negative_stock` (S23). */
  settings: `${API_V1_BASE_PATH}/inventory/settings`,
} as const;

/** Any path `INVENTORY_PATHS` maps to. */
export type InventoryPath = (typeof INVENTORY_PATHS)[keyof typeof INVENTORY_PATHS];

/** State actions of one warehouse (S17). */
export type InventoryWarehouseAction = 'deactivate' | 'reactivate';

/** Action of one posted document that is its own endpoint (S21). */
export type InventoryDocumentAction = 'reversal';

/** Path of one warehouse, with or without its state action (S17). */
export function inventoryWarehousePath(
  warehouseId: string,
  action?: InventoryWarehouseAction,
): string {
  const base = `${API_V1_BASE_PATH}/inventory/warehouses/${encodeURIComponent(warehouseId)}`;
  return action === undefined ? base : `${base}/${action}`;
}

/** Path that moves the default flag to one warehouse (S17). */
export function inventoryWarehouseDefaultPath(warehouseId: string): string {
  return `${inventoryWarehousePath(warehouseId)}/default`;
}

/** Path of one document, with or without the action that reverses it (S21). */
export function inventoryDocumentPath(
  documentId: string,
  action?: InventoryDocumentAction,
): string {
  const base = `${API_V1_BASE_PATH}/inventory/documents/${encodeURIComponent(documentId)}`;
  return action === undefined ? base : `${base}/${action}`;
}

/** Rows per page of the kardex and of a balance list: 50 unless asked otherwise (S18). */
export const INVENTORY_PAGE_DEFAULT_LIMIT = 50;
export const INVENTORY_PAGE_MAX_LIMIT = 200;

/** The stock key a balance, a layer or a kardex page can be filtered by (S18). */
export interface StockKeyQuery {
  readonly warehouseId?: string | null;
  readonly productId?: string | null;
  /** `null` asks for the rows of the product itself, not of one of its variants. */
  readonly variantId?: string | null;
}

/** Values of `GET /api/v1/inventory/balances` (S18). */
export interface StockBalanceQuery extends StockKeyQuery {
  readonly limit?: number;
}

/** Values of `GET /api/v1/inventory/kardex` (S18). */
export interface KardexQuery extends StockKeyQuery {
  /** Rows of one document, so a screen can show the movement of one posting. */
  readonly documentId?: string | null;
  readonly limit?: number;
  /** Opaque: the panel sends it back unchanged; `null` means there is nothing more. */
  readonly cursor?: string | null;
}

/** Values of `GET /api/v1/inventory/layers` (S19). */
export type StockLayerQuery = StockKeyQuery;

/**
 * Encodes a filter as a query string, leaving absent values out so the API lists
 * everything. `URLSearchParams` is a browser and Node API and the contract package
 * stays environment-agnostic, so the query is encoded with the standard functions.
 */
function encodeInventoryQuery(
  values: Readonly<Record<string, string | number | null | undefined>>,
): string {
  const pairs: string[] = [];
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined || value === null) {
      continue;
    }
    pairs.push(`${encodeURIComponent(name)}=${encodeURIComponent(String(value))}`);
  }
  return pairs.join('&');
}

function withQuery(path: string, query: string): string {
  return query === '' ? path : `${path}?${query}`;
}

/** Path of the balance list, filtered by the stock key the screen asked for (S18). */
export function inventoryBalancesPath(query: StockBalanceQuery = {}): string {
  return withQuery(
    INVENTORY_PATHS.balances,
    encodeInventoryQuery({
      warehouseId: query.warehouseId,
      productId: query.productId,
      variantId: query.variantId,
      limit: query.limit,
    }),
  );
}

/** Path of the kardex page, filtered by the stock key or by a document (S18). */
export function inventoryKardexPath(query: KardexQuery = {}): string {
  return withQuery(
    INVENTORY_PATHS.kardex,
    encodeInventoryQuery({
      warehouseId: query.warehouseId,
      productId: query.productId,
      variantId: query.variantId,
      documentId: query.documentId,
      limit: query.limit,
      cursor: query.cursor,
    }),
  );
}

/** Path of the layers of one stock key, oldest first (S19). */
export function inventoryLayersPath(query: StockLayerQuery = {}): string {
  return withQuery(
    INVENTORY_PATHS.layers,
    encodeInventoryQuery({
      warehouseId: query.warehouseId,
      productId: query.productId,
      variantId: query.variantId,
    }),
  );
}

/** Longest name of a warehouse, in characters, after trimming (S17). */
export const INVENTORY_WAREHOUSE_NAME_MAX_LENGTH = 80;

/** Longest reason of a stock document, in characters, after trimming (S21). */
export const INVENTORY_DOCUMENT_REASON_MAX_LENGTH = 200;

/** Decimal places a stock quantity may hold; it is the scale of `numeric(18,4)` (S18). */
export const INVENTORY_QUANTITY_MAX_SCALE = 4;

/** Decimal places a cost may hold; it is the scale of `numeric(24,8)` (S19). */
export const INVENTORY_COST_MAX_SCALE = 8;

/** Integer digits `numeric(24,8)` keeps for a cost, so a larger one cannot be stored (S19). */
export const INVENTORY_COST_MAX_INTEGER_DIGITS = 16;

/** Integer digits `numeric(18,4)` keeps for a quantity, so a larger one cannot be stored (S18). */
export const INVENTORY_QUANTITY_MAX_INTEGER_DIGITS = 14;

/**
 * The kind of a stock document (S21). `receipt`, `adjustment_in`, `adjustment_out`
 * and `issue` are the manual ones a person posts; a `reversal` is the inverse of a
 * posted document and is created by its own endpoint, never by a body.
 */
export const INVENTORY_DOCUMENT_TYPES = [
  'receipt',
  'adjustment_in',
  'adjustment_out',
  'issue',
  'reversal',
] as const;

/** One document type of the closed set above. */
export type InventoryDocumentType = (typeof INVENTORY_DOCUMENT_TYPES)[number];

/** The document types a request body may name: everything but `reversal` (S21). */
export const INVENTORY_MANUAL_DOCUMENT_TYPES = [
  'receipt',
  'adjustment_in',
  'adjustment_out',
  'issue',
] as const;

/** One manual document type of the closed set above. */
export type InventoryManualDocumentType = (typeof INVENTORY_MANUAL_DOCUMENT_TYPES)[number];

/**
 * Status of a stock document. `posted` is the only one for now: a document is
 * posted in one transaction and it is never edited afterwards (S21), so there is no
 * draft and no cancelled state to carry.
 */
export const INVENTORY_DOCUMENT_STATUSES = ['posted'] as const;

/** One document status of the closed set above. */
export type InventoryDocumentStatus = (typeof INVENTORY_DOCUMENT_STATUSES)[number];

/**
 * Kind of movement of one kardex row (S18). It names the document that moved the
 * stock, while the **signed quantity** says the direction: a reversal keeps its own
 * kind, and whether it adds or removes stock is read from its sign.
 */
export const INVENTORY_MOVEMENT_KINDS = [
  'receipt',
  'adjustment_in',
  'adjustment_out',
  'issue',
  'reversal',
] as const;

/** One movement kind of the closed set above. */
export type InventoryMovementKind = (typeof INVENTORY_MOVEMENT_KINDS)[number];

/**
 * Every event the inventory audit trail stores (S22), in the order the migration's
 * check constraint lists them: a warehouse change, and the negative-stock setting.
 * An event is written in the same transaction as the change it describes.
 */
export const INVENTORY_AUDIT_EVENTS = [
  'warehouse_created',
  'warehouse_renamed',
  'warehouse_default_changed',
  'warehouse_deactivated',
  'warehouse_reactivated',
  'negative_stock_enabled',
  'negative_stock_disabled',
] as const;

/** One event name of the closed set above. */
export type InventoryAuditEvent = (typeof INVENTORY_AUDIT_EVENTS)[number];

/** What an inventory audit row is about (S22). */
export const INVENTORY_AUDIT_TARGET_KINDS = ['warehouse', 'inventory_settings'] as const;

/** One target kind of the closed set above. */
export type InventoryAuditTargetKind = (typeof INVENTORY_AUDIT_TARGET_KINDS)[number];

/**
 * A value an audit row keeps of the old or the new state: a decimal string, a
 * boolean, a name or an id. `number` is absent on purpose — a quantity is stored as
 * the exact string PostgreSQL held (S6, S18).
 */
export type InventoryAuditValue = string | boolean | null;

/** Old or new state of one target: the fields that changed, never a whole row. */
export type InventoryAuditValues = Readonly<Record<string, InventoryAuditValue>>;

/**
 * One warehouse of a branch (S17). The name is unique per branch ignoring case,
 * the first warehouse of a business becomes the default, and a deactivated
 * warehouse is never the default.
 */
export interface WarehouseSummary {
  readonly id: string;
  /** The branch of the business the warehouse belongs to (S17). */
  readonly branchId: string;
  /** Trimmed, 1 to 80 characters, unique per branch ignoring case. */
  readonly name: string;
  /** The warehouse the API uses when a request names none; exactly one per business (S17). */
  readonly isDefault: boolean;
  /** A warehouse is deactivated and reactivated, never deleted (S17). */
  readonly isActive: boolean;
}

/** Body of `GET /api/v1/inventory/warehouses`. */
export interface WarehouseListResponse {
  readonly warehouses: readonly WarehouseSummary[];
}

/** Result of creating, renaming, moving to default, deactivating or reactivating one warehouse. */
export interface WarehouseResponse {
  readonly warehouse: WarehouseSummary;
}

/** Body of `POST /api/v1/inventory/warehouses` (S17). */
export interface CreateWarehouseRequest {
  /** The branch the warehouse belongs to, of the session's business. */
  readonly branchId: string;
  readonly name: string;
}

/** Body of `PATCH /api/v1/inventory/warehouses/:warehouseId` (S17). */
export interface RenameWarehouseRequest {
  readonly name: string;
}

/**
 * One cached stock balance (S18): the sum of the kardex rows of one
 * (warehouse, product, variant), in the base unit of the product. The row is the
 * lock target of every movement (S20).
 */
export interface StockBalanceSummary {
  readonly warehouseId: string;
  readonly productId: string;
  /** `null` for a product without variants (S18). */
  readonly variantId: string | null;
  /** Exact decimal string with at most 4 decimal places, never a `number` (S6, S18). */
  readonly quantity: string;
  /** Instant of the last update, ISO 8601 with timezone. */
  readonly updatedAt: string;
}

/** Body of `GET /api/v1/inventory/balances`. */
export interface StockBalanceListResponse {
  readonly balances: readonly StockBalanceSummary[];
}

/** One line of a stock document (S21). The quantity is always positive in storage. */
export interface StockDocumentLineSummary {
  /** 1-based position inside the document; a document keeps its lines in this order. */
  readonly lineNumber: number;
  readonly productId: string;
  readonly variantId: string | null;
  /** Exact decimal string with at most 4 decimal places, never a `number` (S21). */
  readonly quantity: string;
  /** `null` for an exit: the cost of an exit is what the layers it consumed cost (S19). */
  readonly unitCost: string | null;
  /** One of the kernel currencies; `null` exactly when `unitCost` is (S19, S21). */
  readonly currency: string | null;
}

/**
 * One posted stock document (S21), without its lines. The number is sequential per
 * business and type, so two receipts of one business are numbered 1, 2, 3, …
 */
export interface StockDocumentSummary {
  readonly id: string;
  readonly type: InventoryDocumentType;
  readonly number: number;
  readonly warehouseId: string;
  /** Trimmed, up to 200 characters; `null` when the person wrote none (S21). */
  readonly reason: string | null;
  readonly actorUserId: string;
  /** Instant the document was posted, ISO 8601 with timezone. */
  readonly occurredAt: string;
  readonly status: InventoryDocumentStatus;
  /** The posted document this one reverses; `null` for every other document (S21). */
  readonly reversesDocumentId: string | null;
  readonly lineCount: number;
}

/**
 * The cost of one document in a single currency (S19, S23). Costs of different
 * currencies are never added together, so a document carries one of these per
 * currency its layers used.
 */
export interface StockDocumentCostSummary {
  readonly currency: string;
  /** Exact decimal string; the sum of the rows of that currency only. */
  readonly amount: string;
}

/** One document with its lines, in line order (S21). */
export interface StockDocumentDetail extends StockDocumentSummary {
  readonly lines: readonly StockDocumentLineSummary[];
  /**
   * What the document cost, per currency (S19): what the layers it consumed or
   * added are worth. Never a single total, because two currencies are never added.
   */
  readonly costs: readonly StockDocumentCostSummary[];
}

/** Body of `GET /api/v1/inventory/documents`. */
export interface StockDocumentListResponse {
  readonly documents: readonly StockDocumentSummary[];
}

/** Result of posting or of reading one document. */
export interface StockDocumentResponse {
  readonly document: StockDocumentDetail;
}

/** One line of `POST /api/v1/inventory/documents` (S21). */
export interface CreateStockDocumentLineRequest {
  readonly productId: string;
  /** `null` for a product without variants; a product with variants needs one (S18). */
  readonly variantId: string | null;
  /** Exact decimal string greater than zero, at most 4 decimal places. */
  readonly quantity: string;
  /** Required by a `receipt`, forbidden by an `issue` or an `adjustment_out` (S21). */
  readonly unitCost?: string | null;
  /** Required exactly when `unitCost` is (S19, S21). */
  readonly currency?: string | null;
}

/**
 * Body of `POST /api/v1/inventory/documents` (S21). All quantities are positive:
 * the type decides the sign, and the document is posted in one transaction.
 */
export interface CreateStockDocumentRequest {
  readonly warehouseId: string;
  /** One of the four manual types; a reversal is created by its own endpoint (S21). */
  readonly type: InventoryManualDocumentType;
  readonly reason: string | null;
  /** At least one line; the same product and variant appears only once. */
  readonly lines: readonly CreateStockDocumentLineRequest[];
}

/**
 * Body of `POST /api/v1/inventory/documents/:documentId/reversal` (S21): the
 * inverse document is built from the reversed one, so the body only carries why,
 * and the reason is required: a correction says what it corrects.
 */
export interface ReverseStockDocumentRequest {
  /** Trimmed, 1 to 200 characters: the reversal always says why (S21). */
  readonly reason: string;
}

/**
 * One kardex row (S18, S19): the movement of one stock key caused by one line of
 * one document. An exit writes **one row per consumed layer**, so the cost of the
 * exit is the sum of what it consumed.
 */
export interface KardexEntry {
  readonly id: string;
  readonly warehouseId: string;
  readonly productId: string;
  readonly variantId: string | null;
  readonly documentId: string;
  readonly documentType: InventoryDocumentType;
  /** The line of the document that produced this row (S21). */
  readonly lineNumber: number;
  /** Signed exact decimal: negative for an exit, positive for an entry (S18). */
  readonly quantity: string;
  /** Cost of the layer the row used, or the valuation of an uncovered remainder (S19, S23). */
  readonly unitCost: string;
  readonly currency: string;
  /** The layer the row consumed, or received; `null` exactly when `uncovered` (S23). */
  readonly layerId: string | null;
  /** The part of an exit no layer covered, kept for reconciliation (S23). */
  readonly uncovered: boolean;
  readonly actorUserId: string;
  /** Instant of the movement, ISO 8601 with timezone. */
  readonly occurredAt: string;
}

/** Body of `GET /api/v1/inventory/kardex`, newest first. */
export interface KardexListResponse {
  readonly entries: readonly KardexEntry[];
  /** Opaque: the panel sends it back unchanged; `null` means there is nothing more. */
  readonly nextCursor: string | null;
}

/**
 * One FIFO cost layer (S19): what one receipt put into one stock key, at its own
 * unit cost and currency, with the quantity still available. A layer at zero stays
 * for history.
 */
export interface StockLayerSummary {
  readonly id: string;
  readonly warehouseId: string;
  readonly productId: string;
  readonly variantId: string | null;
  /** Instant the layer was received; the FIFO order starts here (S19). */
  readonly receivedAt: string;
  /** The document that received it. */
  readonly documentId: string;
  /** Exact decimal string, greater than zero. */
  readonly quantityReceived: string;
  /** Exact decimal string between zero and `quantityReceived`. */
  readonly quantityRemaining: string;
  /** Exact decimal string with at most 8 decimal places, greater than or equal to zero. */
  readonly unitCost: string;
  /** One of the kernel currencies; costs of different currencies are never added (S19). */
  readonly currency: string;
}

/** Body of `GET /api/v1/inventory/layers`, oldest first. */
export interface StockLayerListResponse {
  readonly layers: readonly StockLayerSummary[];
}

/**
 * The inventory settings of one business (S23). One row per business, so a business
 * that never changed it reads the default `false`.
 */
export interface InventorySettingsSummary {
  /** Whether an exit beyond the available layers is accepted (S23). */
  readonly allowNegativeStock: boolean;
}

/** Result of reading or changing the settings. */
export interface InventorySettingsResponse {
  readonly settings: InventorySettingsSummary;
}

/**
 * Body of `PATCH /api/v1/inventory/settings` (S23): only the owner carries
 * `manageInventorySettings`, so a manager of any other role gets 403 and nothing
 * changes.
 */
export interface UpdateInventorySettingsRequest {
  readonly allowNegativeStock: boolean;
}

/**
 * Payload of the single inventory event of the shared outbox (S22): one row per
 * posted document, written in the same transaction as the document.
 */
export interface InventoryDocumentPostedPayload {
  readonly documentId: string;
  readonly type: InventoryDocumentType;
  readonly number: number;
  readonly warehouseId: string;
  /** Instant the document was posted, ISO 8601 with timezone. */
  readonly occurredAt: string;
}

/**
 * Envelope code of each inventory failure (S17-S24). The client switches on the
 * code and shows the message next to the field; a code never changes for a given
 * situation.
 */
export const INVENTORY_ERROR_CODES = {
  /** 409, `CONFLICT`: the name is taken in the branch, ignoring case (S17). */
  duplicateWarehouseName: 'CONFLICT',
  /** 409, `CONFLICT`: the warehouse still holds stock, so it cannot be deactivated (S17). */
  warehouseHasStock: 'CONFLICT',
  /** 409, `CONFLICT`: an inactive warehouse cannot become the default one (S17). */
  inactiveWarehouseCannotBeDefault: 'CONFLICT',
  /** 409, `CONFLICT`: the default warehouse cannot be deactivated, so the flag moves first (S17). */
  defaultWarehouseCannotBeDeactivated: 'CONFLICT',
  /** 409, `CONFLICT`: an exit beyond the available stock, negative stock off (S18, S20, S23). */
  insufficientStock: 'CONFLICT',
  /** 409, `CONFLICT`: a document is reversed at most once (S21). */
  documentAlreadyReversed: 'CONFLICT',
  /** 409, `CONFLICT`: a reversal is never reversed; correct the original with a new document (S21). */
  reversalOfReversal: 'CONFLICT',
  /** 409, `CONFLICT`: only a posted document is reversible (S21). */
  documentNotPosted: 'CONFLICT',
  /** 409, `CONFLICT`: an entry whose layers a later exit consumed is not reversible (S21). */
  reversalLayersConsumed: 'CONFLICT',
  /** 400, `VALIDATION_ERROR`: only a `stockable` product holds stock (S18). */
  productNotStockable: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: a product with variants needs one (S18). */
  variantRequired: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: a product without variants refuses one (S18). */
  variantNotAllowed: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: the variant belongs to another product (S18). */
  variantForeign: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: a document without lines (S21). */
  emptyDocument: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: the same product and variant twice in one document (S21). */
  duplicateDocumentLine: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: a decimal quantity for a product not sold by weight (S18). */
  invalidQuantity: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: a quantity of zero or less (S21). */
  quantityNotPositive: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: a receipt line without its unit cost and currency (S21). */
  missingUnitCost: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: an exit line that carries a cost (S21). */
  costNotAllowed: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: a cost that is not an exact decimal >= 0 of the scale (S19). */
  invalidUnitCost: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: a currency outside the kernel set (S19). */
  invalidCurrency: 'VALIDATION_ERROR',
  /** 403, `FORBIDDEN`: the role does not carry the capability the endpoint needs (S24). */
  forbidden: 'FORBIDDEN',
  /** 404, `NOT_FOUND`: no such warehouse in the session's business (S17). */
  unknownWarehouse: 'NOT_FOUND',
  /** 404, `NOT_FOUND`: no such document in the session's business (S21). */
  unknownDocument: 'NOT_FOUND',
  /** 404, `NOT_FOUND`: no such branch in the session's business (S17). */
  unknownBranch: 'NOT_FOUND',
  /** 404, `NOT_FOUND`: no such product in the session's business (S18). */
  unknownProduct: 'NOT_FOUND',
  /** 404, `NOT_FOUND`: no such variant in the session's business (S18). */
  unknownVariant: 'NOT_FOUND',
  /** 400, `VALIDATION_ERROR`: a rejected inventory body, next to its field. */
  validation: 'VALIDATION_ERROR',
} as const;

/** Any code `INVENTORY_ERROR_CODES` maps to. */
export type InventoryErrorCode = (typeof INVENTORY_ERROR_CODES)[keyof typeof INVENTORY_ERROR_CODES];

/**
 * Spanish messages whose exact wording is part of the contract (S17-S24). Each
 * failure has its own text: two failures sharing one message could not be told
 * apart by a person.
 */
export const INVENTORY_ERROR_MESSAGES = {
  duplicateWarehouseName: 'Ya existe un almacén con ese nombre en la sucursal.',
  warehouseHasStock: 'No puedes desactivar un almacén que todavía tiene existencias.',
  inactiveWarehouseCannotBeDefault:
    'No puedes marcar como predeterminado un almacén desactivado: actívalo primero.',
  defaultWarehouseCannotBeDeactivated:
    'No puedes desactivar el almacén predeterminado: elige otro como predeterminado primero.',
  insufficientStock: 'No hay existencias suficientes en ese almacén para esa salida.',
  documentAlreadyReversed: 'Ese documento ya fue corregido por un documento de reversión.',
  reversalOfReversal:
    'No puedes revertir una reversión: corrige el documento original con un documento nuevo.',
  documentNotPosted: 'Solo un documento registrado se puede revertir.',
  reversalLayersConsumed:
    'No puedes revertir esa entrada: una salida posterior ya consumió sus capas.',
  productNotStockable: 'Solo un producto almacenable tiene existencias.',
  variantRequired: 'Ese producto tiene variantes: indica la variante.',
  variantNotAllowed: 'Ese producto no tiene variantes: no puedes indicar una.',
  variantForeign: 'La variante no pertenece a ese producto.',
  emptyDocument: 'El documento necesita al menos una línea.',
  duplicateDocumentLine:
    'Ese producto y esa variante están dos veces en el documento: reúnelos en una línea.',
  invalidQuantity: 'Solo los productos que se venden por peso admiten cantidades decimales.',
  quantityNotPositive: 'La cantidad de una línea del documento debe ser mayor que cero.',
  missingUnitCost: 'Una entrada indica el costo unitario y la moneda de cada línea.',
  costNotAllowed: 'Una salida no indica costo: el costo lo determina la capa que consume.',
  invalidUnitCost:
    'El costo debe ser un decimal exacto mayor o igual que cero, con 8 decimales como máximo.',
  invalidCurrency: 'La moneda no es válida.',
  forbidden: 'No tienes permiso para realizar esta acción.',
  unknownWarehouse: 'El almacén no existe.',
  unknownDocument: 'El documento no existe.',
  unknownBranch: 'La sucursal no existe.',
  unknownProduct: 'El producto no existe.',
  unknownVariant: 'La variante no existe.',
  validation: 'Revisa los datos del formulario.',
} as const;

/**
 * Messages of a rejected inventory body (HTTP 400, `VALIDATION_ERROR`). The form
 * shows each one next to its input through
 * `INVENTORY_VALIDATION_FIELD_BY_MESSAGE`.
 */
export const INVENTORY_VALIDATION_MESSAGES = {
  warehouseNameRequired: 'El nombre del almacén es obligatorio.',
  warehouseNameTooLong: 'El nombre del almacén no puede superar los 80 caracteres.',
  warehouseNameInvalid: 'El nombre del almacén contiene caracteres no válidos.',
  warehouseBranchRequired: 'La sucursal del almacén es obligatoria.',
  warehouseRequired: 'El almacén es obligatorio.',
  documentTypeInvalid: 'El tipo de documento no es válido.',
  documentLinesRequired: 'Agrega al menos una línea al documento.',
  documentReasonTooLong: 'El motivo no puede superar los 200 caracteres.',
  documentReasonInvalid: 'El motivo contiene caracteres no válidos.',
  documentReasonRequired: 'Indica el motivo del documento.',
  documentLineProductRequired: 'El producto de la línea es obligatorio.',
  quantityRequired: 'La cantidad es obligatoria.',
  quantityInvalid: 'La cantidad no es un decimal exacto.',
  quantityScale: 'La cantidad no puede tener más de 4 decimales.',
  unitCostInvalid: 'El costo no es un decimal exacto.',
  unitCostScale: 'El costo no puede tener más de 8 decimales.',
  negativeStockRequired: 'Indica si se permite el stock negativo.',
} as const;

/** Field of an inventory body a message belongs to. */
export type InventoryField =
  | 'name'
  | 'branchId'
  | 'warehouseId'
  | 'documentId'
  | 'type'
  | 'reason'
  | 'lines'
  | 'lineNumber'
  | 'productId'
  | 'variantId'
  | 'quantity'
  | 'unitCost'
  | 'currency'
  | 'allowNegativeStock';

/**
 * Every inventory validation message, mapped to the input that produced it. A
 * message missing here has no field to be shown next to.
 */
export const INVENTORY_VALIDATION_FIELD_BY_MESSAGE: Readonly<Record<string, InventoryField>> = {
  [INVENTORY_VALIDATION_MESSAGES.warehouseNameRequired]: 'name',
  [INVENTORY_VALIDATION_MESSAGES.warehouseNameTooLong]: 'name',
  [INVENTORY_VALIDATION_MESSAGES.warehouseNameInvalid]: 'name',
  [INVENTORY_VALIDATION_MESSAGES.warehouseBranchRequired]: 'branchId',
  [INVENTORY_VALIDATION_MESSAGES.warehouseRequired]: 'warehouseId',
  [INVENTORY_VALIDATION_MESSAGES.documentTypeInvalid]: 'type',
  [INVENTORY_VALIDATION_MESSAGES.documentLinesRequired]: 'lines',
  [INVENTORY_VALIDATION_MESSAGES.documentReasonTooLong]: 'reason',
  [INVENTORY_VALIDATION_MESSAGES.documentReasonInvalid]: 'reason',
  [INVENTORY_VALIDATION_MESSAGES.documentReasonRequired]: 'reason',
  [INVENTORY_VALIDATION_MESSAGES.documentLineProductRequired]: 'productId',
  [INVENTORY_VALIDATION_MESSAGES.quantityRequired]: 'quantity',
  [INVENTORY_VALIDATION_MESSAGES.quantityInvalid]: 'quantity',
  [INVENTORY_VALIDATION_MESSAGES.quantityScale]: 'quantity',
  [INVENTORY_VALIDATION_MESSAGES.unitCostInvalid]: 'unitCost',
  [INVENTORY_VALIDATION_MESSAGES.unitCostScale]: 'unitCost',
  [INVENTORY_VALIDATION_MESSAGES.negativeStockRequired]: 'allowNegativeStock',
  // The refusals of S17-S24 that belong to one input travel next to it as well.
  [INVENTORY_ERROR_MESSAGES.duplicateWarehouseName]: 'name',
  [INVENTORY_ERROR_MESSAGES.inactiveWarehouseCannotBeDefault]: 'warehouseId',
  [INVENTORY_ERROR_MESSAGES.defaultWarehouseCannotBeDeactivated]: 'warehouseId',
  [INVENTORY_ERROR_MESSAGES.warehouseHasStock]: 'warehouseId',
  [INVENTORY_ERROR_MESSAGES.insufficientStock]: 'quantity',
  [INVENTORY_ERROR_MESSAGES.productNotStockable]: 'productId',
  [INVENTORY_ERROR_MESSAGES.variantRequired]: 'variantId',
  [INVENTORY_ERROR_MESSAGES.variantNotAllowed]: 'variantId',
  [INVENTORY_ERROR_MESSAGES.variantForeign]: 'variantId',
  [INVENTORY_ERROR_MESSAGES.emptyDocument]: 'lines',
  [INVENTORY_ERROR_MESSAGES.duplicateDocumentLine]: 'lines',
  [INVENTORY_ERROR_MESSAGES.invalidQuantity]: 'quantity',
  [INVENTORY_ERROR_MESSAGES.quantityNotPositive]: 'quantity',
  [INVENTORY_ERROR_MESSAGES.missingUnitCost]: 'unitCost',
  [INVENTORY_ERROR_MESSAGES.costNotAllowed]: 'unitCost',
  [INVENTORY_ERROR_MESSAGES.invalidUnitCost]: 'unitCost',
  [INVENTORY_ERROR_MESSAGES.invalidCurrency]: 'currency',
  [INVENTORY_ERROR_MESSAGES.unknownWarehouse]: 'warehouseId',
  [INVENTORY_ERROR_MESSAGES.unknownDocument]: 'documentId',
  [INVENTORY_ERROR_MESSAGES.reversalLayersConsumed]: 'documentId',
  [INVENTORY_ERROR_MESSAGES.unknownBranch]: 'branchId',
  [INVENTORY_ERROR_MESSAGES.unknownProduct]: 'productId',
  [INVENTORY_ERROR_MESSAGES.unknownVariant]: 'variantId',
};
