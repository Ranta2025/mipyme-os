import type { StockLayerQuery } from '@mipyme-os/contracts';
import type { StockKey } from './stock-balance.repository';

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
  /**
   * The layers of one stock key with something left, locked `FOR UPDATE` and ordered
   * `received_at`, then `id` (S19, S20).
   *
   * The lock is taken **after** the balance row of the key: a concurrent exit waits on
   * the balance and reads the remainders the previous one committed, so the same layer
   * quantity is never consumed twice. The order is the FIFO order of the key, which is
   * the tail of the one layer lock order of `lockByDocument`, so an exit and the reversal
   * of a multi-line document take the layers in the same direction.
   */
  lockOpenByKey(key: StockKey): Promise<readonly StockLayerRow[]>;
  /**
   * The most recent layer of the key, whatever its remainder (S23).
   *
   * The uncovered part of an exit is valued at **this** layer's cost and currency, so
   * it is read without the `quantity_remaining > 0` filter: the latest layer may be a
   * layer a previous exit already consumed, and its cost is still the cost of the key.
   * The read happens under the balance lock, so it sees what this posting consumes.
   */
  findLatestByKey(key: StockKey): Promise<StockLayerRow | undefined>;
  /**
   * Every layer one document created, locked `FOR UPDATE` in the one layer lock order of
   * the module (S20, S21): warehouse, product, variant (a missing variant first),
   * `received_at`, `id`, all ascending.
   *
   * Reversing an entry consumes exactly these layers, and it must refuse when one of
   * them is no longer whole, so it reads them under the lock the exit writers use. A
   * document may name several keys, which is why the order is the key order of
   * `lock-order.ts` and not `id` alone: an exit takes the same layers key by key, and two
   * opposite directions would deadlock (`40P01`).
   */
  lockByDocument(documentId: string, businessId: string): Promise<readonly StockLayerRow[]>;
  /**
   * The layers with those ids, locked `FOR UPDATE` in the very same order as
   * `lockByDocument` (S20, S21).
   *
   * Reversing an exit puts back what each kardex row took, layer by layer, and the
   * kardex names the layers by id. The three locked reads share one total order, and the
   * balance rows of every key were taken first (S20).
   */
  lockByIds(businessId: string, ids: readonly string[]): Promise<readonly StockLayerRow[]>;
  /** Writes the remainder of a locked layer (S19, S21); a layer is never deleted. */
  setRemaining(change: StockLayerEdit): Promise<StockLayerRow>;
}

export interface StockLayerEdit {
  readonly id: string;
  readonly businessId: string;
  /** Exact decimal string between zero and `quantityReceived` (S19). */
  readonly quantityRemaining: string;
}
