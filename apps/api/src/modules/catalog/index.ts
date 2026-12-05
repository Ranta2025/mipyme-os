/**
 * Cross-module surface of the catalog feature (S7).
 *
 * Another feature imports from here and nothing else of this module: the
 * dependency-cruiser rule `api-module-internals-are-private` enforces it. The
 * module itself is what Nest wires; the price resolution is the first read model
 * another block needs (S38), and it is a function over the caller's unit of work
 * so the price a sale resolves cannot change before the sale is committed.
 */
export { CatalogModule } from './catalog.module';
export {
  buildPriceResolutionService,
  resolveCatalogPrice,
} from './infrastructure/catalog-price-resolution';
export type { PriceResolutionInput } from './application/price-resolution.service';
export type { Price } from './domain/price';
