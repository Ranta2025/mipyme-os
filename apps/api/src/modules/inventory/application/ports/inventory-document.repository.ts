import type { InventoryDocumentType } from '@mipyme-os/contracts';

/**
 * Driven port: the posted stock documents and their lines (S21).
 *
 * A document is written once and never edited: the port has no `update` and the
 * migration refuses one. `lockCounter` is the serialisation point of the numbering:
 * it locks the `(business, type)` row, creates it at zero when the business posts its
 * first document of that type, and returns the last number handed out, so two
 * concurrent receipts get 1 and 2 instead of both getting 1.
 *
 * Lock order of a posting (S20): the actor row, then the counter, then the balance
 * rows. The counter comes before the balances because the document needs its number
 * before its lines exist, and every posting takes the same two classes in the same
 * order.
 */
export const INVENTORY_DOCUMENT_REPOSITORY = Symbol('InventoryDocumentRepository');

export interface NewStockDocument {
  readonly businessId: string;
  readonly type: InventoryDocumentType;
  /** Sequential per business and type; taken under the counter lock. */
  readonly number: number;
  readonly warehouseId: string;
  /** Trimmed and bounded, or `null`. */
  readonly reason: string | null;
  readonly actorUserId: string;
  readonly occurredAt: Date;
  /**
   * The posted document this one reverses; `null` for every other document (S21).
   * A partial unique index allows one reversal per document, so a second insert is
   * the `409` of the contract even if two writers raced past the read.
   */
  readonly reversesDocumentId?: string | null;
}

export interface NewStockDocumentLine {
  readonly businessId: string;
  readonly documentId: string;
  /** 1-based position inside the document. */
  readonly lineNumber: number;
  readonly productId: string;
  readonly variantId: string | null;
  /** Exact decimal string greater than zero, always positive in storage. */
  readonly quantity: string;
  /** `null` for an exit; the layers it consumed say what it cost (S19). */
  readonly unitCost: string | null;
  readonly currency: string | null;
}

export interface StockDocumentRow {
  readonly id: string;
  readonly businessId: string;
  readonly type: InventoryDocumentType;
  readonly number: number;
  readonly warehouseId: string;
  readonly reason: string | null;
  readonly actorUserId: string;
  readonly occurredAt: Date;
  readonly status: string;
  readonly reversesDocumentId: string | null;
  readonly lineCount: number;
}

export interface StockDocumentLineRow {
  readonly lineNumber: number;
  readonly productId: string;
  readonly variantId: string | null;
  readonly quantity: string;
  readonly unitCost: string | null;
  readonly currency: string | null;
}

export interface StockDocumentDetailRow {
  readonly document: StockDocumentRow;
  readonly lines: readonly StockDocumentLineRow[];
  /** What the document cost, per currency, and never summed across them (S19). */
  readonly costs: readonly StockDocumentCostRow[];
}

/** One cost total of a document in a single currency (S19). */
export interface StockDocumentCostRow {
  readonly currency: string;
  /** Exact decimal string; the sum of the rows of that currency only. */
  readonly amount: string;
}

/**
 * The filters of the document list (S21). The contract has no cursor for this list —
 * `StockDocumentListResponse` carries the documents only, and the paginated history of
 * the block is the kardex — so the page is bounded by `limit` and newest first.
 */
export interface StockDocumentQuery {
  readonly warehouseId?: string | null;
  readonly type?: InventoryDocumentType | null;
  readonly limit: number;
}

export interface StockDocumentPage {
  readonly documents: readonly StockDocumentRow[];
}

export interface InventoryDocumentRepository {
  /**
   * Locks the counter row of the `(business, type)` pair, creates it when the
   * business has never posted that type, and returns the last number handed out.
   */
  lockCounter(businessId: string, type: InventoryDocumentType): Promise<number>;
  insertDocument(input: NewStockDocument): Promise<StockDocumentRow>;
  insertLines(lines: readonly NewStockDocumentLine[]): Promise<void>;
  /**
   * The document row of the session's business, after taking the correction scope.
   *
   * `inventory_document` is append-only: the application role holds `INSERT` and
   * `SELECT` and no `UPDATE`, and PostgreSQL answers `42501` to `FOR UPDATE` on it (a
   * locking clause needs `UPDATE`). The serialisation point of a reversal is therefore
   * an **advisory transaction lock** keyed by the document and the business — the same
   * pattern the warehouse and price-list writers use — and the row is read plainly, so
   * two corrections of one document wait for each other and the second one reads what
   * the first committed. The partial unique index on `reverses_document_id` is the
   * database's own last word.
   */
  lockInBusiness(documentId: string, businessId: string): Promise<StockDocumentRow | undefined>;
  /** The posted document that reverses this one, or `undefined` (S21). */
  findReversalOf(documentId: string, businessId: string): Promise<StockDocumentRow | undefined>;
  /** The document with its lines in line order, or `undefined` in this business. */
  findDetail(documentId: string, businessId: string): Promise<StockDocumentDetailRow | undefined>;
  /** The documents of the business, newest first, bounded by the page limit (S21). */
  list(businessId: string, query: StockDocumentQuery): Promise<StockDocumentPage>;
}
