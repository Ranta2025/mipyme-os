/**
 * Cross-module surface of the catalog feature (S7).
 *
 * Another feature imports from here and nothing else of this module: the
 * dependency-cruiser rule `api-module-internals-are-private` enforces it. The
 * module itself is what Nest wires; the price resolution is the first read model
 * another block needs (S38), and it is a function over the caller's unit of work
 * so the price a sale resolves cannot change before the sale is committed.
 *
 * The stock facts are the second one (S18): the inventory module asks them before
 * it accepts a movement, and it gets plain data instead of a catalog row so the
 * two domains stay apart.
 */
export { CatalogModule } from './catalog.module';
export {
  buildPriceResolutionService,
  resolveCatalogPrice,
} from './infrastructure/catalog-price-resolution';
export {
  findCatalogStockFacts,
  type CatalogStockFacts,
  type CatalogStockFactsInput,
  type CatalogStockFactsLock,
  type CatalogStockFactsOptions,
  type CatalogVariantFacts,
} from './infrastructure/catalog-stock-facts';
export type { PriceResolutionInput } from './application/price-resolution.service';
export type { Price } from './domain/price';
export {
  PRODUCT_STOCK_USAGE,
  type ProductStockUsage,
} from './application/ports/product-stock-usage.port';
