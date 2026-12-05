import { eq } from 'drizzle-orm';
import type {
  InventorySettings,
  InventorySettingsChange,
  InventorySettingsRepository,
} from '../application/ports/inventory-settings.repository';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { inventorySettings } from './inventory.schema';

/**
 * Drizzle adapter of `InventorySettingsRepository` (S23).
 *
 * `lockOrCreate` creates the row with the default `false` when the business never
 * changed the setting and then locks it `FOR UPDATE`, so two owners changing it at the
 * same moment serialise and the second one reads what the first committed. The table
 * grants `INSERT` and `UPDATE` for exactly these two statements.
 */
const columns = {
  businessId: inventorySettings.businessId,
  allowNegativeStock: inventorySettings.allowNegativeStock,
};

export class PostgresInventorySettingsRepository implements InventorySettingsRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async find(businessId: string): Promise<InventorySettings | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(inventorySettings)
      .where(eq(inventorySettings.businessId, businessId))
      .limit(1);
    return rows[0];
  }

  async lockOrCreate(businessId: string): Promise<InventorySettings> {
    const transaction = this.unitOfWork.currentTransaction();
    await transaction.insert(inventorySettings).values({ businessId }).onConflictDoNothing();
    const rows = await transaction
      .select(columns)
      .from(inventorySettings)
      .where(eq(inventorySettings.businessId, businessId))
      .for('update');
    const row = rows[0];
    if (row === undefined) {
      throw new Error('La fila de ajustes no existe después de crearla.');
    }
    return row;
  }

  async set(change: InventorySettingsChange): Promise<InventorySettings> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .update(inventorySettings)
      .set({ allowNegativeStock: change.allowNegativeStock })
      .where(eq(inventorySettings.businessId, change.businessId))
      .returning(columns);
    const row = rows[0];
    if (row === undefined) {
      throw new Error('La fila de ajustes que se iba a cambiar no existe.');
    }
    return row;
  }
}
