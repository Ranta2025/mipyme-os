/**
 * Driven port: the warehouses of the session's business (S17).
 *
 * Every read is scoped by `businessId` from the session (S7). A warehouse is never
 * deleted: it is deactivated and reactivated, and the name stays taken after the
 * deactivation too, because the unique index of the branch compares `lower(name)`.
 *
 * Three rules are decided by the database, so two parallel requests leave exactly
 * one winner:
 *
 * - `inventory_warehouse_branch_name_lower_unique`: one name per branch, ignoring
 *   case. `create` and `rename` translate its `23505` into
 *   `DuplicateWarehouseNameError` (the `409` of the contract).
 * - `inventory_warehouse_single_default_unique`: one default per business, as a
 *   partial unique index. `makeDefault` **clears the stored default first** and then
 *   sets the flag on the target, as two statements of one unit, so the index never
 *   holds two defaults.
 * - `inventory_warehouse_default_active_check`: the default is a warehouse a
 *   movement can use. The use case refuses the state first.
 *
 * Lock order of every warehouse write (S20): the actor row — held by
 * `requireInventoryManager` — then, only on the creation path, `lockCreateScope`
 * (a transaction-scoped advisory lock of the business), then the warehouse rows in
 * `id` ascending order (`lockAllInBusiness`, `lockInBusiness`). The advisory lock
 * exists because the **first** warehouse of a business is the default one and, on
 * an empty business, there is no row to lock.
 */
export const WAREHOUSE_REPOSITORY = Symbol('WarehouseRepository');

/** One warehouse as the rows hold it. */
export interface Warehouse {
  readonly id: string;
  readonly businessId: string;
  readonly branchId: string;
  readonly name: string;
  readonly isDefault: boolean;
  readonly isActive: boolean;
}

/** One warehouse to create, already trimmed and accepted by the domain (S17). */
export interface NewWarehouse {
  readonly businessId: string;
  readonly branchId: string;
  /** Trimmed, 1 to 80 characters; unique per branch ignoring case. */
  readonly name: string;
  /** `true` only for the first warehouse of a business (S17). */
  readonly isDefault: boolean;
}

export interface WarehouseEdit {
  readonly id: string;
  readonly businessId: string;
  readonly name: string;
}

export interface WarehouseActiveChange {
  readonly id: string;
  readonly businessId: string;
  readonly isActive: boolean;
}

export interface WarehouseDefaultChange {
  readonly id: string;
  readonly businessId: string;
}

export interface WarehouseRepository {
  /** The warehouses of the business, ordered by branch and then by name ignoring case. */
  list(businessId: string): Promise<readonly Warehouse[]>;
  /**
   * Serialises the creation of the first warehouse of a business: a
   * transaction-scoped advisory lock keyed on the business, released when the unit
   * ends (S17).
   */
  lockCreateScope(businessId: string): Promise<void>;
  /**
   * Locks **every** warehouse row of the business in `id` ascending order (S20) and
   * returns them, so two parallel `make-default` requests wait for each other in one
   * order and the second one reads the flags the first one committed.
   */
  lockAllInBusiness(businessId: string): Promise<readonly Warehouse[]>;
  /** The row lock of a rename or a state action, so two of them serialise on it. */
  lockInBusiness(id: string, businessId: string): Promise<Warehouse | undefined>;
  /**
   * The exact quantity of **any** balance row of the warehouse that is not zero, or
   * `'0'` when every row is zero (S17). A negative balance counts as stock: it means
   * movements a receipt still has to reconcile, and hiding it by deactivation would
   * hide a debt.
   */
  findNonZeroStock(warehouseId: string, businessId: string): Promise<string>;
  /** @throws DuplicateWarehouseNameError when the branch already has that name. */
  create(input: NewWarehouse): Promise<Warehouse>;
  /** @throws DuplicateWarehouseNameError when another warehouse holds that name. */
  rename(input: WarehouseEdit): Promise<Warehouse | undefined>;
  setActive(input: WarehouseActiveChange): Promise<Warehouse | undefined>;
  /**
   * Clears the stored default flag of the business and sets it on this warehouse, as
   * two statements of one unit in that order (S17), so the partial unique index never
   * holds two defaults.
   */
  makeDefault(input: WarehouseDefaultChange): Promise<Warehouse | undefined>;
}
