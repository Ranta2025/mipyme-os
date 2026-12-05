/**
 * Driven port: the inventory settings of one business (S23).
 *
 * One row per business, created lazily with `allow_negative_stock` `false`: a
 * business that never changed it reads the default without a row having to be
 * planted by hand. `lockOrCreate` takes the row `FOR UPDATE`, so two owners changing
 * the setting at the same moment serialise and the second one reads what the first
 * committed.
 *
 * Only the owner reaches a write here (capability `manageInventorySettings`), and
 * every change appends its audit row in the same unit of work.
 */
export const INVENTORY_SETTINGS_REPOSITORY = Symbol('InventorySettingsRepository');

export interface InventorySettings {
  readonly businessId: string;
  readonly allowNegativeStock: boolean;
}

export interface InventorySettingsChange {
  readonly businessId: string;
  readonly allowNegativeStock: boolean;
}

export interface InventorySettingsRepository {
  /** The settings of the business, or `undefined` when the row was never created. */
  find(businessId: string): Promise<InventorySettings | undefined>;
  /** Creates the row with the default when it is missing and locks it `FOR UPDATE`. */
  lockOrCreate(businessId: string): Promise<InventorySettings>;
  set(change: InventorySettingsChange): Promise<InventorySettings>;
}
