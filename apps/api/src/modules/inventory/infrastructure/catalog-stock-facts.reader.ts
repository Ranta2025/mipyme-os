import { findCatalogStockFacts, type CatalogStockFacts } from '../../catalog';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import type {
  StockFacts,
  StockFactsInput,
  StockFactsReader,
} from '../application/ports/stock-facts.reader';

/**
 * Adapter of `StockFactsReader` over the catalog's public read model (S18, S7).
 *
 * It is the only line of the inventory module that touches the catalog, and it imports
 * it from `modules/catalog/index.ts` — what the dependency-cruiser rule
 * `api-module-internals-are-private` allows — so the two verticals stay apart: no
 * schema, no repository and no use case of the catalog is reachable from here.
 *
 * The catalog answers inside the caller's transaction, so the facts the posting
 * validates are the ones the transaction commits with.
 *
 * `lock: 'share'` is the product row lock of S23: the catalog reads the product (and the
 * variant the line names) `FOR SHARE` in the statement that returns the fields, so a
 * movement of the first stock of a product serialises against an edit of its base unit
 * or its weight rule instead of validating fields that a concurrent edit is about to
 * change. See `stock-document.service.ts` for the place it takes in the lock order.
 */
export class CatalogStockFactsReader implements StockFactsReader {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async find(input: StockFactsInput): Promise<StockFacts | undefined> {
    const facts = await findCatalogStockFacts(
      this.unitOfWork,
      input,
      input.lock === undefined ? {} : { lock: input.lock },
    );
    return facts === undefined ? undefined : toStockFacts(facts);
  }
}

function toStockFacts(facts: CatalogStockFacts): StockFacts {
  return {
    productId: facts.productId,
    type: facts.type,
    isActive: facts.isActive,
    soldByWeight: facts.soldByWeight,
    baseUnitId: facts.baseUnitId,
    variantIds: facts.variantIds,
    variant: facts.variant === null ? null : { ...facts.variant },
  };
}
