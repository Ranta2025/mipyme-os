import type { CatalogProductType } from '@mipyme-os/contracts';

/**
 * Driven port: what the catalog answers about a product before a stock movement is
 * accepted (S18, S23).
 *
 * The inventory module reaches the catalog only through its public `index.ts`
 * (`.dependency-cruiser.cjs`), and the adapter of this port is the one place that
 * calls `findCatalogStockFacts`. The facts travel as plain data — the kind, the
 * weight rule, the base unit and the variants — so the inventory domain never
 * imports the catalog module and the use case passes them to
 * `assertDocumentLines`.
 *
 * The read happens **inside the caller's transaction**, so the product cannot turn
 * into a service or gain a variant between the check and the movement. With
 * `lock: 'share'` the read takes the product row `FOR SHARE` in the statement that
 * returns the fields, so the movement holds the row until it commits (S23).
 *
 * Lock order of a posting: actor, warehouse, the product rows `share` in `id` ascending
 * order, the document counter, the balances and then the layers of each key. The catalog
 * takes the actor and the product row `update`, in that order, so the two blocks never
 * wait for each other in a cycle.
 */
export const STOCK_FACTS_READER = Symbol('StockFactsReader');

export interface StockVariantFacts {
  readonly id: string;
  readonly productId: string;
  readonly isActive: boolean;
}

export interface StockFacts {
  readonly productId: string;
  /** `stockable`, `service` or `combo`; only the first one holds stock (S18). */
  readonly type: CatalogProductType;
  readonly isActive: boolean;
  readonly soldByWeight: boolean;
  /** The unit every quantity of the product is stored in (S9, S18). */
  readonly baseUnitId: string;
  /** Every variant of the product, so a line must name one of them (S18). */
  readonly variantIds: readonly string[];
  /** The variant the caller named, found in the business whatever its product. */
  readonly variant: StockVariantFacts | null;
}

export interface StockFactsInput {
  readonly businessId: string;
  readonly productId: string;
  readonly variantId: string | null;
  /**
   * The row lock the catalog takes before it answers (S23). `'share'` reads the
   * product row (and the variant row, when one is named) with `FOR SHARE` in the
   * statement that returns the facts, so the posting holds the product until it
   * commits and an edit of the frozen fields waits for it. A plain read without the
   * lock is the answer a caller that only validates a body uses.
   */
  readonly lock?: StockFactsLock;
}

/** The lock strengths of the stock facts read: none, or the product row `FOR SHARE`. */
export type StockFactsLock = 'share';

export interface StockFactsReader {
  /** `undefined` when the business has no such product: the `404` of the contract. */
  find(input: StockFactsInput): Promise<StockFacts | undefined>;
}
