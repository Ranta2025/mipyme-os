import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { Clock } from '../domain/ports/clock.port';
import { resolvePrice, type PriceCandidate } from '../domain/price-resolution';
import type { Price } from '../domain/price';
import type { PriceListRepository } from './ports/price-list.repository';
import type { PriceRepository } from './ports/price.repository';
import type { ProductRepository } from './ports/product.repository';
import type { VariantRepository } from './ports/variant.repository';

/**
 * Which price a sale uses (S38), as a use case of the catalog.
 *
 * The order is the one `resolvePrice` fixes: the variant price valid at the
 * instant, else the product-level price, else nothing. An inactive list, product or
 * variant resolves to nothing — a price of a row nobody can sell is not a price —
 * and an id that is not a row of the business resolves to nothing as well: the
 * question is "which price applies?", and "none" is a complete answer to it.
 *
 * **It never opens a unit of work of its own.** `resolve` joins the caller's
 * transaction, which is what lets another module read the price of a sale inside
 * the transaction that records the sale (the module exports it through its
 * `index.ts`). `resolveInUnit` is the read of the panel, which has no transaction of
 * its own yet.
 */
export const PRICE_RESOLUTION_SERVICE = Symbol('PriceResolutionService');

export interface PriceResolutionServiceDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly priceLists: PriceListRepository;
  readonly prices: PriceRepository;
  readonly products: ProductRepository;
  readonly variants: VariantRepository;
  readonly clock: Clock;
}

/** What a sale asks for (S38). */
export interface PriceResolutionInput {
  readonly businessId: string;
  readonly productId: string;
  readonly variantId: string | null;
  readonly unitId: string;
  readonly currency: string;
  /** Absent means the clock instant. */
  readonly at?: Date;
  /** Absent or `null` means the default list of the business (S35). */
  readonly priceListId?: string | null;
}

export class PriceResolutionService {
  constructor(private readonly deps: PriceResolutionServiceDependencies) {}

  /** The price of that sale, or `null`; it runs in the caller's unit of work. */
  async resolve(input: PriceResolutionInput): Promise<Price | null> {
    const at = input.at ?? this.deps.clock.now();

    // S35, S38: the named list, or the default one when the request names none. A
    // list of another business is not found, so it resolves to nothing.
    const list =
      input.priceListId === undefined || input.priceListId === null
        ? await this.deps.priceLists.findDefault(input.businessId)
        : await this.deps.priceLists.findInBusiness(input.priceListId, input.businessId);
    if (list === undefined) {
      return null;
    }

    const product = await this.deps.products.findInBusiness(input.productId, input.businessId);
    if (product === undefined) {
      return null;
    }

    // S38: a variant that is not a variant of this product asks for nothing, so the
    // product-level price is not used behind its back either.
    let variantId: string | null = null;
    let variantActive = false;
    if (input.variantId !== null) {
      const variant = await this.deps.variants.findInBusiness(input.variantId, input.businessId);
      if (variant === undefined || variant.productId !== product.product.id) {
        return null;
      }
      variantId = variant.id;
      variantActive = variant.isActive;
    }

    const rows = await this.deps.prices.listValidAt({
      businessId: input.businessId,
      priceListId: list.id,
      productId: product.product.id,
      unitId: input.unitId,
      currency: input.currency,
      at,
    });
    const byId = new Map(rows.map((price) => [price.id, price]));
    const found = resolvePrice(
      {
        productId: product.product.id,
        variantId,
        unitId: input.unitId,
        currency: input.currency,
        at,
        priceListId: list.id,
        priceListActive: list.isActive,
        productActive: product.product.isActive,
        variantActive,
      },
      rows.map(toCandidate),
    );
    return found === null ? null : (byId.get(found.id) ?? null);
  }

  /** The same question over the request's own unit of work (S38). */
  async resolveInUnit(input: PriceResolutionInput): Promise<Price | null> {
    return await this.deps.unitOfWork.run(async () => await this.resolve(input));
  }
}

/** A stored price as the pure resolver reads it (S38). */
function toCandidate(price: Price): PriceCandidate {
  return {
    id: price.id,
    priceListId: price.priceListId,
    productId: price.productId,
    variantId: price.variantId,
    unitId: price.unitId,
    currency: price.currency,
    amount: price.amount,
    validFrom: price.validFrom,
    validTo: price.validTo,
  };
}
