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
 * into a service or gain a variant between the check and the movement.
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
}

export interface StockFactsReader {
  /** `undefined` when the business has no such product: the `404` of the contract. */
  find(input: StockFactsInput): Promise<StockFacts | undefined>;
}
