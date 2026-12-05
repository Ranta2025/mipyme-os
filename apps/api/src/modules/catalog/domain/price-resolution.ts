import { priceIsOpenAt } from './price';

/**
 * Which price a sale uses (S38), as a pure function over candidate rows.
 *
 * The order is the one S38 fixes and it is decided here once, so inventory, the
 * POS and the panel cannot disagree:
 *
 * 1. the **variant price** valid at the instant, when the sale names a variant;
 * 2. else the **product-level price** valid at the instant, which applies to
 *    every variant (S36);
 * 3. else nothing.
 *
 * An inactive list, product or variant resolves to nothing as well: a price of a
 * row nobody can sell is not a price. The function does not read a database and
 * does not know about time zones: the caller reads the rows inside its
 * transaction, passes the flags of the three rows they hang from and the instant
 * it already fixed.
 */

/** One price row the repository read, as the resolution reasons about it (S38). */
export interface PriceCandidate {
  readonly id: string;
  readonly priceListId: string;
  readonly productId: string;
  /** `null` is a product-level price. */
  readonly variantId: string | null;
  readonly unitId: string;
  readonly currency: string;
  readonly amount: string;
  readonly validFrom: Date;
  readonly validTo: Date | null;
}

/** What a sale asks for, plus the active flags of the rows it names (S38). */
export interface PriceResolutionRequest {
  readonly productId: string;
  /** The variant the sale names; `null` asks for the product-level price. */
  readonly variantId: string | null;
  readonly unitId: string;
  readonly currency: string;
  /** Instant of the sale; the range is half-open, so `[validFrom, validTo)`. */
  readonly at: Date;
  /** The chosen list, already resolved to the default one when absent (S35). */
  readonly priceListId: string;
  readonly priceListActive: boolean;
  readonly productActive: boolean;
  /** Only consulted when the sale names a variant. */
  readonly variantActive: boolean;
}

/**
 * The price of a sale at an instant, or `null` when nothing applies (S38).
 *
 * Two rows cannot both apply to the same variant-level key: the exclusion
 * constraint of migration 0008 refuses overlapping ranges, so `find` picks the
 * only candidate and there is no tie to break.
 */
export function resolvePrice(
  request: PriceResolutionRequest,
  candidates: readonly PriceCandidate[],
): PriceCandidate | null {
  if (!request.priceListActive || !request.productActive) {
    return null;
  }
  if (request.variantId !== null && !request.variantActive) {
    return null;
  }

  const usable = candidates.filter(
    (candidate) =>
      candidate.priceListId === request.priceListId &&
      candidate.productId === request.productId &&
      candidate.unitId === request.unitId &&
      candidate.currency === request.currency &&
      priceIsOpenAt(candidate, request.at),
  );

  if (request.variantId !== null) {
    const variantPrice = usable.find((candidate) => candidate.variantId === request.variantId);
    if (variantPrice !== undefined) {
      return variantPrice;
    }
  }

  return usable.find((candidate) => candidate.variantId === null) ?? null;
}
