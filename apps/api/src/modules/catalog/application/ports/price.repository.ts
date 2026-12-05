import type { Price } from '../../domain/price';

/**
 * Driven port: the history of prices (S15, S36, S37).
 *
 * A price is never updated in place and never deleted: setting a new one closes
 * the **open** price of the same key at the new start (`closeAt`, which only writes
 * `valid_to`) and inserts the new row, both in the caller's unit of work. That is
 * what makes a price that already started keep its amount forever.
 *
 * Two reads are about time and are separate on purpose:
 *
 * - `lockOpenForKey` is the write path of `set`: it takes the open price of the key
 *   `FOR UPDATE`, so two parallel sets of the same key serialise and the second one
 *   sees the row the first one closed;
 * - `listValidAt` is the read path of the resolution (S38): every candidate row
 *   whose half-open range contains the instant, with the variant-level and the
 *   product-level rows of a product together, so the domain function decides the
 *   order.
 *
 * The database decides that two ranges of one key never overlap
 * (`catalog_price_no_overlap_exclusion`, migration 0008) and raises `23P01`;
 * `create` translates it into `OverlappingPriceError` (the `409` of the contract),
 * so two parallel writes leave one winner instead of an overlap.
 */
export const PRICE_REPOSITORY = Symbol('PriceRepository');

/** The (list, product, variant, unit, currency) a price belongs to (S36). */
export interface PriceKey {
  readonly businessId: string;
  readonly priceListId: string;
  readonly productId: string;
  /** `null` is a product-level price: it applies to every variant. */
  readonly variantId: string | null;
  readonly unitId: string;
  readonly currency: string;
}

/** The bounded, ordered read of the prices of one list (S36, S37). */
export interface PriceListQuery {
  readonly businessId: string;
  readonly priceListId: string;
  readonly productId?: string;
  readonly variantId?: string;
  /** Only the prices valid at this instant; absent reads the whole history. */
  readonly at?: Date;
  readonly limit: number;
}

/** The candidates of one key valid at an instant, for the resolution (S38). */
export interface PriceValidityQuery extends Omit<PriceKey, 'variantId'> {
  readonly at: Date;
}

/** One price to store, already accepted by the domain (S36, S37). */
export interface NewPrice extends PriceKey {
  /** Exact decimal string, at most 8 decimal places; never a `number`. */
  readonly amount: string;
  readonly validFrom: Date;
  /** `null` leaves the price open. */
  readonly validTo: Date | null;
  /** The user that set it (S16). */
  readonly actorUserId: string;
}

export interface PriceClose {
  readonly id: string;
  readonly businessId: string;
  /** The instant the range ends, exclusive; only `valid_to` is written. */
  readonly validTo: Date;
}

export interface PriceRepository {
  /** The prices of one list, ordered by product, variant, unit, currency, start. */
  list(query: PriceListQuery): Promise<readonly Price[]>;
  findInBusiness(id: string, businessId: string): Promise<Price | undefined>;
  /** The row lock of an end, so two ends of one price serialise on it (S37). */
  lockInBusiness(id: string, businessId: string): Promise<Price | undefined>;
  /** The open price of the key, locked for the rest of the unit (S37). */
  lockOpenForKey(key: PriceKey): Promise<Price | undefined>;
  /**
   * The prices of that key valid at the instant: the product-level rows and, when
   * a variant is named, its variant-level rows. The order is the domain's call
   * (S38), so the rows come in `id` order.
   */
  listValidAt(query: PriceValidityQuery): Promise<readonly Price[]>;
  /** @throws OverlappingPriceError when another price of the key overlaps the range. */
  create(input: NewPrice): Promise<Price>;
  /** Closes an open price at that instant; a closed one is left untouched (S37). */
  closeAt(input: PriceClose): Promise<Price | undefined>;
}
