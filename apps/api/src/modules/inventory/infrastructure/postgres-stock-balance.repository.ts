import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type {
  StockBalance,
  StockBalanceChange,
  StockBalancePage,
  StockBalanceRepository,
  StockKey,
} from '../application/ports/stock-balance.repository';
import type { StockKeyQuery } from '@mipyme-os/contracts';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { inventoryStockBalance } from './inventory.schema';

/**
 * Drizzle adapter of `StockBalanceRepository` (S18, S20).
 *
 * `lockOrCreate` is the lock target of every movement, and it is two statements for a
 * reason: the row of a key nobody touched does not exist yet, so the insert creates it
 * with `ON CONFLICT DO NOTHING` (the unique key folds a missing variant into a fixed
 * uuid) and the select then takes it `FOR UPDATE`. Two concurrent postings of one key
 * therefore serialise on the row: the second one waits for the first to commit and then
 * reads the quantity it wrote.
 *
 * `add` is one statement with `quantity = quantity + $delta`, so the arithmetic happens
 * inside the lock and in PostgreSQL's exact `numeric`; a caller that wants to know the
 * result gets the written row back.
 *
 * `variantId` is compared with `is null` when it is missing, which is the same row the
 * unique index folds, so a product-level key never collides with a variant key.
 */
const columns = {
  id: inventoryStockBalance.id,
  businessId: inventoryStockBalance.businessId,
  warehouseId: inventoryStockBalance.warehouseId,
  productId: inventoryStockBalance.productId,
  variantId: inventoryStockBalance.variantId,
  quantity: inventoryStockBalance.quantity,
  updatedAt: inventoryStockBalance.updatedAt,
};

function variantPredicate(variantId: string | null) {
  return variantId === null
    ? isNull(inventoryStockBalance.variantId)
    : eq(inventoryStockBalance.variantId, variantId);
}

export class PostgresStockBalanceRepository implements StockBalanceRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async lockOrCreate(key: StockKey): Promise<StockBalance> {
    const transaction = this.unitOfWork.currentTransaction();
    // S18, S20: the row of the key must exist before it can be locked; creating it is a
    // no-op when another transaction already did.
    await transaction
      .insert(inventoryStockBalance)
      .values({
        businessId: key.businessId,
        warehouseId: key.warehouseId,
        productId: key.productId,
        variantId: key.variantId,
      })
      .onConflictDoNothing();
    const rows = await transaction
      .select(columns)
      .from(inventoryStockBalance)
      .where(
        and(
          eq(inventoryStockBalance.businessId, key.businessId),
          eq(inventoryStockBalance.warehouseId, key.warehouseId),
          eq(inventoryStockBalance.productId, key.productId),
          variantPredicate(key.variantId),
        ),
      )
      // The lock of the movement (S20): the second posting of the key waits here.
      .for('update');
    const row = rows[0];
    if (row === undefined) {
      throw new Error('La fila de existencias de la clave no existe después de crearla.');
    }
    return row;
  }

  async add(change: StockBalanceChange): Promise<StockBalance> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .update(inventoryStockBalance)
      .set({
        // Exact `numeric` arithmetic inside the lock, never a JavaScript number (S6).
        quantity: sql`${inventoryStockBalance.quantity} + ${change.quantity}::numeric`,
        updatedAt: change.updatedAt,
      })
      .where(eq(inventoryStockBalance.id, change.id))
      .returning(columns);
    const row = rows[0];
    if (row === undefined) {
      throw new Error('La fila de existencias que se iba a mover no existe.');
    }
    return row;
  }

  async list(
    businessId: string,
    query: StockKeyQuery & { readonly limit: number },
  ): Promise<StockBalancePage> {
    return {
      balances: await this.unitOfWork
        .currentTransaction()
        .select(columns)
        .from(inventoryStockBalance)
        .where(
          and(
            eq(inventoryStockBalance.businessId, businessId),
            query.warehouseId === null || query.warehouseId === undefined
              ? undefined
              : eq(inventoryStockBalance.warehouseId, query.warehouseId),
            query.productId === null || query.productId === undefined
              ? undefined
              : eq(inventoryStockBalance.productId, query.productId),
            query.variantId === null || query.variantId === undefined
              ? undefined
              : variantPredicate(query.variantId),
          ),
        )
        .orderBy(
          asc(inventoryStockBalance.warehouseId),
          asc(inventoryStockBalance.productId),
          // A product-level key sorts before every variant of the product, which is the
          // same order `lock-order.ts` fixes for the locks (S20).
          sql`${inventoryStockBalance.variantId} asc nulls first`,
          asc(inventoryStockBalance.id),
        )
        .limit(query.limit),
    };
  }
}
