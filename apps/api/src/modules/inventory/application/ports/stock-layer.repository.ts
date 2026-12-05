import type { StockLayerQuery } from '@mipyme-os/contracts';

/**
 * Driven port: the FIFO cost layers (S3, S19).
 *
 * A receipt inserts one layer per line with the quantity it received and the same
 * quantity remaining; an exit (T18) writes back the remainders it consumed under the
 * balance lock. A layer at zero stays for history and leaves the FIFO read, which
 * only lists the layers with something left.
 */
export const STOCK_LAYER_REPOSITORY = Symbol('StockLayerRepository');

export interface NewStockLayer {
  readonly businessId: string;
  readonly warehouseId: string;
  readonly productId: string;
  readonly variantId: string | null;
  readonly documentId: string;
  /** Exact decimal string greater than zero. */
  readonly quantityReceived: string;
  /** The same quantity: a new layer has nothing consumed yet. */
  readonly quantityRemaining: string;
  /** Exact decimal string greater than or equal to zero, at most 8 places. */
  readonly unitCost: string;
  readonly currency: string;
  /** Instant the layer was received; the FIFO order starts here. */
  readonly receivedAt: Date;
}

export interface StockLayerRow {
  readonly id: string;
  readonly businessId: string;
  readonly warehouseId: string;
  readonly productId: string;
  readonly variantId: string | null;
  readonly documentId: string;
  readonly receivedAt: Date;
  readonly quantityReceived: string;
  readonly quantityRemaining: string;
  readonly unitCost: string;
  readonly currency: string;
}

export interface StockLayerRepository {
  create(layer: NewStockLayer): Promise<StockLayerRow>;
  /**
   * The layers of the business with something left, oldest first (S19), filtered by
   * the stock key. Bounded by the contract's page maximum.
   */
  list(businessId: string, query: StockLayerQuery): Promise<readonly StockLayerRow[]>;
}
