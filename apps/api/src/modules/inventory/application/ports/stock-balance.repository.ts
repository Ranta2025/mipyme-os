import type { StockKeyQuery } from '@mipyme-os/contracts';

/**
 * Driven port: the cached stock of one (warehouse, product, variant) (S18).
 *
 * A balance row is the **lock target** of every movement (S20): `lockOrCreate` makes
 * sure the row exists (a key nobody touched yet has no row) and then takes it
 * `FOR UPDATE`, so two concurrent postings of one key wait for each other and the
 * second one reads the quantity the first one committed.
 *
 * The quantity is an exact decimal string, `numeric(18,4)`, in the base unit of the
 * product. It may be negative when the owner allowed it (S23); the use case of an
 * exit is the one that decides whether that is acceptable.
 */
export const STOCK_BALANCE_REPOSITORY = Symbol('StockBalanceRepository');

/** The key of one balance row: `variantId` is `null` for a product without variants. */
export interface StockKey {
  readonly businessId: string;
  readonly warehouseId: string;
  readonly productId: string;
  readonly variantId: string | null;
}

export interface StockBalance {
  readonly id: string;
  readonly businessId: string;
  readonly warehouseId: string;
  readonly productId: string;
  readonly variantId: string | null;
  /** Exact decimal string, `numeric(18,4)`; never a `number` (S6, S18). */
  readonly quantity: string;
  readonly updatedAt: Date;
}

export interface StockBalanceChange {
  readonly id: string;
  /** Exact signed decimal string added to the stored quantity. */
  readonly quantity: string;
  readonly updatedAt: Date;
}

export interface StockBalancePage {
  readonly balances: readonly StockBalance[];
}

export interface StockBalanceRepository {
  /**
   * Inserts the row of the key if it does not exist (`ON CONFLICT DO NOTHING` over
   * the unique key, which folds a missing variant into a fixed uuid) and then locks
   * it `FOR UPDATE`, so the caller owns the row for the rest of the unit.
   */
  lockOrCreate(key: StockKey): Promise<StockBalance>;
  /** Adds a signed quantity to a locked row and returns the stored result. */
  add(change: StockBalanceChange): Promise<StockBalance>;
  /** The balances of the business, filtered and ordered by the stock key (S18). */
  list(
    businessId: string,
    query: StockKeyQuery & { readonly limit: number },
  ): Promise<StockBalancePage>;
}
