import { and, asc, desc, eq, isNull, sql, inArray } from 'drizzle-orm';
import type {
  NewStockLayer,
  StockLayerEdit,
  StockLayerRepository,
  StockLayerRow,
} from '../application/ports/stock-layer.repository';
import type { StockKey } from '../application/ports/stock-balance.repository';
import { INVENTORY_PAGE_MAX_LIMIT, type StockLayerQuery } from '@mipyme-os/contracts';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { inventoryLayer } from './inventory.schema';

/**
 * Drizzle adapter of `StockLayerRepository` (S19).
 *
 * `create` inserts one layer per entry line with `quantity_remaining` equal to what it
 * received: nothing has consumed it yet. An exit (T18) will write the remainder back
 * under the balance lock, which is why the table grants `UPDATE` and no `DELETE`.
 *
 * `list` is the FIFO order of S19 — `received_at`, then `id`, both ascending — over the
 * layers that still have something left, filtered by the stock key and capped at the
 * contract's page maximum. A layer at zero stays for history and leaves this read,
 * exactly like the partial FIFO index of the migration.
 */
const columns = {
  id: inventoryLayer.id,
  businessId: inventoryLayer.businessId,
  warehouseId: inventoryLayer.warehouseId,
  productId: inventoryLayer.productId,
  variantId: inventoryLayer.variantId,
  documentId: inventoryLayer.documentId,
  receivedAt: inventoryLayer.receivedAt,
  quantityReceived: inventoryLayer.quantityReceived,
  quantityRemaining: inventoryLayer.quantityRemaining,
  unitCost: inventoryLayer.unitCost,
  currency: inventoryLayer.currency,
};

function variantPredicate(variantId: string | null) {
  return variantId === null
    ? isNull(inventoryLayer.variantId)
    : eq(inventoryLayer.variantId, variantId);
}

/** The stock key of one layer, as every locked read filters it. */
function keyPredicate(key: StockKey) {
  return and(
    eq(inventoryLayer.businessId, key.businessId),
    eq(inventoryLayer.warehouseId, key.warehouseId),
    eq(inventoryLayer.productId, key.productId),
    variantPredicate(key.variantId),
  );
}

export class PostgresStockLayerRepository implements StockLayerRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async create(layer: NewStockLayer): Promise<StockLayerRow> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .insert(inventoryLayer)
      .values({
        businessId: layer.businessId,
        warehouseId: layer.warehouseId,
        productId: layer.productId,
        variantId: layer.variantId,
        documentId: layer.documentId,
        quantityReceived: layer.quantityReceived,
        quantityRemaining: layer.quantityRemaining,
        unitCost: layer.unitCost,
        currency: layer.currency,
        receivedAt: layer.receivedAt,
      })
      .returning(columns);
    const row = rows[0];
    if (row === undefined) {
      throw new Error('La inserción de la capa no devolvió ninguna fila.');
    }
    return row;
  }

  async list(businessId: string, query: StockLayerQuery): Promise<readonly StockLayerRow[]> {
    return await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(inventoryLayer)
      .where(
        and(
          eq(inventoryLayer.businessId, businessId),
          sql`${inventoryLayer.quantityRemaining} > 0`,
          query.warehouseId === null || query.warehouseId === undefined
            ? undefined
            : eq(inventoryLayer.warehouseId, query.warehouseId),
          query.productId === null || query.productId === undefined
            ? undefined
            : eq(inventoryLayer.productId, query.productId),
          query.variantId === null || query.variantId === undefined
            ? undefined
            : variantPredicate(query.variantId),
        ),
      )
      // S19: oldest first, with the id as tiebreak.
      .orderBy(asc(inventoryLayer.receivedAt), asc(inventoryLayer.id))
      .limit(INVENTORY_PAGE_MAX_LIMIT);
  }

  async lockOpenByKey(key: StockKey): Promise<readonly StockLayerRow[]> {
    return await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(inventoryLayer)
      .where(
        and(
          keyPredicate(key),
          // A layer at zero stays for history and cannot contribute to an exit.
          sql`${inventoryLayer.quantityRemaining} > 0`,
        ),
      )
      // S19, S20: FIFO order and the order the lock is taken in, so two postings of
      // one key never wait for each other in a cycle.
      .orderBy(asc(inventoryLayer.receivedAt), asc(inventoryLayer.id))
      .for('update');
  }

  async findLatestByKey(key: StockKey): Promise<StockLayerRow | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(inventoryLayer)
      .where(keyPredicate(key))
      // S23: the most recent layer of the key, consumed or not, values the uncovered part.
      .orderBy(desc(inventoryLayer.receivedAt), desc(inventoryLayer.id))
      .limit(1);
    return rows[0];
  }

  async lockByDocument(documentId: string, businessId: string): Promise<readonly StockLayerRow[]> {
    return await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(inventoryLayer)
      .where(
        and(eq(inventoryLayer.businessId, businessId), eq(inventoryLayer.documentId, documentId)),
      )
      // One order for every writer of the class: `id` ascending (S20).
      .orderBy(asc(inventoryLayer.id))
      .for('update');
  }

  async lockByIds(businessId: string, ids: readonly string[]): Promise<readonly StockLayerRow[]> {
    if (ids.length === 0) {
      return [];
    }
    return await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(inventoryLayer)
      .where(and(eq(inventoryLayer.businessId, businessId), inArray(inventoryLayer.id, [...ids])))
      .orderBy(asc(inventoryLayer.id))
      .for('update');
  }

  async setRemaining(change: StockLayerEdit): Promise<StockLayerRow> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .update(inventoryLayer)
      .set({ quantityRemaining: change.quantityRemaining })
      .where(
        and(eq(inventoryLayer.id, change.id), eq(inventoryLayer.businessId, change.businessId)),
      )
      .returning(columns);
    const row = rows[0];
    if (row === undefined) {
      throw new Error('La capa que se iba a mover no existe.');
    }
    return row;
  }
}
