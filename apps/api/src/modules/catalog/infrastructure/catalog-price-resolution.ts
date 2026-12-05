import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import type { Price } from '../domain/price';
import {
  PriceResolutionService,
  type PriceResolutionInput,
} from '../application/price-resolution.service';
import { PostgresPriceListRepository } from './postgres-price-list.repository';
import { PostgresPriceRepository } from './postgres-price.repository';
import { PostgresProductRepository } from './postgres-product.repository';
import { PostgresVariantRepository } from './postgres-variant.repository';
import { SystemClock } from './system-clock';

/**
 * The price a sale uses, for the modules that come after the catalog (S38).
 *
 * This is the **public API of the block**: inventory and sales import the function
 * from `modules/catalog/index.ts` and pass their own unit of work, so the read joins
 * the transaction that records the sale — the price cannot change between the
 * moment it is resolved and the moment the document that used it is committed.
 *
 * It is port-based like every use case: the service depends on
 * `PriceListRepository`, `PriceRepository`, `ProductRepository` and
 * `VariantRepository`, and this factory is the only place that knows the adapters.
 */
export function buildPriceResolutionService(
  unitOfWork: PostgresUnitOfWork,
): PriceResolutionService {
  return new PriceResolutionService({
    unitOfWork,
    priceLists: new PostgresPriceListRepository(unitOfWork),
    prices: new PostgresPriceRepository(unitOfWork),
    products: new PostgresProductRepository(unitOfWork),
    variants: new PostgresVariantRepository(unitOfWork),
    clock: new SystemClock(),
  });
}

/**
 * Resolves the price of a sale inside the caller's transaction (S38).
 *
 * @returns the price that applies, or `null` when the list, the product, the
 * variant or the instant has none.
 *
 * @example
 * const price = await resolveCatalogPrice(unitOfWork, {
 *   businessId: actor.businessId,
 *   productId: line.productId,
 *   variantId: line.variantId,
 *   unitId: line.unitId,
 *   currency: 'CUP',
 *   at: now,
 * });
 */
export async function resolveCatalogPrice(
  unitOfWork: PostgresUnitOfWork,
  input: PriceResolutionInput,
): Promise<Price | null> {
  return await buildPriceResolutionService(unitOfWork).resolve(input);
}
