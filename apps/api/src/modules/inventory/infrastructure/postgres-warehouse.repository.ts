import { and, asc, eq, ne, sql } from 'drizzle-orm';
import type {
  NewWarehouse,
  Warehouse,
  WarehouseActiveChange,
  WarehouseDefaultChange,
  WarehouseEdit,
  WarehouseRepository,
} from '../application/ports/warehouse.repository';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { postgresErrorCode } from '../../../platform/database/postgres-errors';
import { DuplicateWarehouseNameError } from '../domain/inventory-errors';
import { inventoryStockBalance, inventoryWarehouse } from './inventory.schema';

/**
 * Drizzle adapter of `WarehouseRepository` (S17).
 *
 * Every statement goes through `currentTransaction()`. Two things migration 0009
 * decides are translated here and nowhere else:
 *
 * - `inventory_warehouse_branch_name_lower_unique` raises `23505` and becomes
 *   `DuplicateWarehouseNameError`, so two parallel creations of one name in one branch
 *   leave exactly one winner and the loser answers the `409` of the contract;
 * - `makeDefault` clears the stored default of the business and then sets the flag on the
 *   target, as **two statements** of one transaction. The partial unique index of the
 *   single default is not deferrable and PostgreSQL checks it row by row, so one
 *   statement that rewrites both rows can leave two defaults in the middle and the server
 *   refuses it. Clearing first empties the index and the second statement adds one row.
 *
 * `lockCreateScope` is the only lock of the block that is not a row lock: on an empty
 * business there is no warehouse row to take, and the first warehouse decides the default
 * flag. A transaction-scoped advisory lock keyed on the business makes two parallel first
 * creations wait for each other; the catalog uses the same primitive for the first price
 * list (S35) and the identity module for the login throttle.
 *
 * `findNonZeroStock` answers the deactivation rule of S17 with one row: the first balance
 * of the warehouse whose quantity is not zero, or `'0'`. A negative balance counts as
 * stock, which is what the domain function expects.
 */
const columns = {
  id: inventoryWarehouse.id,
  businessId: inventoryWarehouse.businessId,
  branchId: inventoryWarehouse.branchId,
  name: inventoryWarehouse.name,
  isDefault: inventoryWarehouse.isDefault,
  isActive: inventoryWarehouse.isActive,
};

const NAME_CONSTRAINT = 'inventory_warehouse_branch_name_lower_unique';

/** The constraint a `23505` broke, when the server reports it. */
function uniqueConstraintOf(error: unknown): string | undefined {
  for (const candidate of [error, (error as { cause?: unknown } | null)?.cause]) {
    if (typeof candidate !== 'object' || candidate === null) {
      continue;
    }
    const constraint = (candidate as { constraint?: unknown }).constraint;
    if (typeof constraint === 'string') {
      return constraint;
    }
  }
  return undefined;
}

function translateNameViolation(error: unknown): never {
  if (postgresErrorCode(error) === '23505' && uniqueConstraintOf(error) === NAME_CONSTRAINT) {
    throw new DuplicateWarehouseNameError();
  }
  throw error;
}

export class PostgresWarehouseRepository implements WarehouseRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async list(businessId: string): Promise<readonly Warehouse[]> {
    return await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(inventoryWarehouse)
      .where(eq(inventoryWarehouse.businessId, businessId))
      .orderBy(
        asc(inventoryWarehouse.branchId),
        sql`lower(${inventoryWarehouse.name})`,
        asc(inventoryWarehouse.id),
      );
  }

  async lockCreateScope(businessId: string): Promise<void> {
    await this.unitOfWork
      .currentTransaction()
      .execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`inventory_warehouse:${businessId}`}, 0))`,
      );
  }

  async lockAllInBusiness(businessId: string): Promise<readonly Warehouse[]> {
    return await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(inventoryWarehouse)
      .where(eq(inventoryWarehouse.businessId, businessId))
      // The fixed order of S20: `id` ascending, so two `make-default` requests wait for
      // each other in one order and the second one reads what the first wrote.
      .orderBy(asc(inventoryWarehouse.id))
      .for('update');
  }

  async lockInBusiness(id: string, businessId: string): Promise<Warehouse | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(inventoryWarehouse)
      .where(and(eq(inventoryWarehouse.id, id), eq(inventoryWarehouse.businessId, businessId)))
      .for('update');
    return rows[0];
  }

  async findNonZeroStock(warehouseId: string, businessId: string): Promise<string> {
    // These balances are read without a lock, and that is safe only because every
    // posting takes the warehouse row lock before its balances, and the deactivation
    // that calls this holds that same row lock (`lockInBusiness`): the fixed order is
    // actor, warehouse, counter, balances. So a posting and this check cannot
    // interleave — a new balance either committed before the deactivation got its turn
    // at the row or waits until the deactivation commits.
    const rows = await this.unitOfWork
      .currentTransaction()
      .select({ quantity: inventoryStockBalance.quantity })
      .from(inventoryStockBalance)
      .where(
        and(
          eq(inventoryStockBalance.businessId, businessId),
          eq(inventoryStockBalance.warehouseId, warehouseId),
          sql`${inventoryStockBalance.quantity} <> 0`,
        ),
      )
      .limit(1);
    return rows[0]?.quantity ?? '0';
  }

  async create(input: NewWarehouse): Promise<Warehouse> {
    try {
      const rows = await this.unitOfWork
        .currentTransaction()
        .insert(inventoryWarehouse)
        .values({
          businessId: input.businessId,
          branchId: input.branchId,
          name: input.name,
          isDefault: input.isDefault,
        })
        .returning(columns);
      const row = rows[0];
      if (row === undefined) {
        throw new Error('La inserción del almacén no devolvió ninguna fila.');
      }
      return row;
    } catch (error) {
      translateNameViolation(error);
    }
  }

  async rename(input: WarehouseEdit): Promise<Warehouse | undefined> {
    try {
      const rows = await this.unitOfWork
        .currentTransaction()
        .update(inventoryWarehouse)
        .set({ name: input.name })
        .where(
          and(
            eq(inventoryWarehouse.id, input.id),
            eq(inventoryWarehouse.businessId, input.businessId),
          ),
        )
        .returning(columns);
      return rows[0];
    } catch (error) {
      translateNameViolation(error);
    }
  }

  async setActive(input: WarehouseActiveChange): Promise<Warehouse | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .update(inventoryWarehouse)
      .set({ isActive: input.isActive })
      .where(
        and(
          eq(inventoryWarehouse.id, input.id),
          eq(inventoryWarehouse.businessId, input.businessId),
        ),
      )
      .returning(columns);
    return rows[0];
  }

  async makeDefault(input: WarehouseDefaultChange): Promise<Warehouse | undefined> {
    const transaction = this.unitOfWork.currentTransaction();
    // Two statements, in this order (S17): the partial unique index of the single
    // default is checked row by row, so rewriting both rows in one statement can
    // momentarily hold two defaults and the index refuses it. Clearing the stored
    // default of the business first empties the index, and the second statement adds the
    // row the request named.
    await transaction
      .update(inventoryWarehouse)
      .set({ isDefault: false })
      .where(
        and(
          eq(inventoryWarehouse.businessId, input.businessId),
          eq(inventoryWarehouse.isDefault, true),
          ne(inventoryWarehouse.id, input.id),
        ),
      );
    const rows = await transaction
      .update(inventoryWarehouse)
      .set({ isDefault: true })
      .where(
        and(
          eq(inventoryWarehouse.id, input.id),
          eq(inventoryWarehouse.businessId, input.businessId),
        ),
      )
      .returning(columns);
    return rows[0];
  }
}
