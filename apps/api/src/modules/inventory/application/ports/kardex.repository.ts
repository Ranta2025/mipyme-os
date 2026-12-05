import type { KardexCursor } from '../../domain/kardex-cursor';

/**
 * Driven port: the kardex (S18), the source of truth of the stock.
 *
 * The port has `append` and `list` and nothing else: a kardex row is never updated
 * nor deleted — the migration refuses both statements and TRUNCATE with triggers, and
 * the application role holds only `SELECT` and `INSERT`.
 *
 * An entry writes **one row per line**, naming the document, the line and the layer
 * it added (S18, S19). The signed quantity says the direction and the row keeps the
 * cost of its layer in the layer's own currency.
 */
export const KARDEX_REPOSITORY = Symbol('KardexRepository');

export interface NewKardexEntry {
  readonly businessId: string;
  readonly warehouseId: string;
  readonly productId: string;
  readonly variantId: string | null;
  readonly documentId: string;
  readonly lineNumber: number;
  /** The layer the row added or consumed; `null` exactly when `uncovered` (S23). */
  readonly layerId: string | null;
  readonly uncovered: boolean;
  /** Signed exact decimal: positive for an entry, negative for an exit (S18). */
  readonly quantity: string;
  readonly unitCost: string;
  readonly currency: string;
  readonly actorUserId: string;
  readonly occurredAt: Date;
}

/** One kardex row with the type of the document that produced it. */
export interface KardexRow {
  readonly id: string;
  readonly warehouseId: string;
  readonly productId: string;
  readonly variantId: string | null;
  readonly documentId: string;
  readonly documentType: string;
  readonly lineNumber: number;
  readonly quantity: string;
  readonly unitCost: string;
  readonly currency: string;
  readonly layerId: string | null;
  readonly uncovered: boolean;
  readonly actorUserId: string;
  readonly occurredAt: Date;
}

export interface KardexQueryInput {
  readonly warehouseId?: string | null;
  readonly productId?: string | null;
  readonly variantId?: string | null;
  readonly documentId?: string | null;
  readonly limit: number;
  readonly cursor?: KardexCursor;
}

export interface KardexPage {
  readonly entries: readonly KardexRow[];
  /** `null` when there is nothing more; the last row's key otherwise. */
  readonly nextCursor: KardexCursor | null;
}

export interface KardexRepository {
  append(entry: NewKardexEntry): Promise<void>;
  /** The rows of the business, newest first, with a bounded keyset page (S18). */
  list(businessId: string, query: KardexQueryInput): Promise<KardexPage>;
  /**
   * Every row of one document, in line and insertion order (S21).
   *
   * A reversal mirrors this document's movements one by one: an entry wrote one row
   * per line, an exit one row per consumed layer plus at most one uncovered row, and
   * the inverse writes the same rows with the opposite sign. Insertion order is
   * `line_number` and then the row id, which is the order the rows were written in.
   */
  listByDocument(businessId: string, documentId: string): Promise<readonly KardexRow[]>;
}
