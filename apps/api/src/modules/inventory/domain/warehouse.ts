import Decimal from 'decimal.js';
import {
  DefaultWarehouseCannotBeDeactivatedError,
  InactiveWarehouseCannotBeDefaultError,
  WarehouseHasStockError,
} from './inventory-errors';
import { assertWarehouseNameValue } from './inventory-values';

/**
 * Rules of a warehouse (S17).
 *
 * A warehouse belongs to a branch, its name is unique per branch ignoring case
 * (the unique index of the migration decides it under concurrency), the first
 * warehouse of a business becomes the default and "make default" moves the flag in
 * one transaction. Two rules are about the row and not the body, so they live here:
 *
 * 1. **an inactive warehouse cannot be the default one**: the default is what a
 *    movement uses when a request names none, so it has to be usable, and the
 *    check constraint of the table says the same.
 * 2. **a warehouse that still holds stock cannot be deactivated**, and neither can
 *    the default one: deactivating it would leave the business without a usable
 *    default, so the flag moves first.
 */

const DECIMAL = Decimal.clone({ precision: 40, toExpPos: 1e9, toExpNeg: -1e9 });

/** The name of a warehouse: trimmed, 1 to 80 characters, no control characters (S17). */
export function assertWarehouseName(value: unknown): string {
  return assertWarehouseNameValue(value);
}

/**
 * Refuses making an inactive warehouse the default one (S17).
 *
 * @throws InactiveWarehouseCannotBeDefaultError when the warehouse is deactivated.
 */
export function assertWarehouseDefaultable(warehouse: { readonly isActive: boolean }): void {
  if (!warehouse.isActive) {
    throw new InactiveWarehouseCannotBeDefaultError();
  }
}

/**
 * Refuses deactivating a warehouse that is the default one or still holds stock (S17).
 *
 * `stockQuantity` is the cached balance of the warehouse, the exact decimal string
 * the column holds. A negative balance counts as stock too: it means the warehouse
 * has movements a receipt still has to reconcile (S23), so hiding it by deactivation
 * would hide a debt.
 *
 * @throws DefaultWarehouseCannotBeDeactivatedError when the warehouse is the default.
 * @throws WarehouseHasStockError when its balance is not exactly zero.
 */
export function assertWarehouseDeactivatable(
  warehouse: { readonly isDefault: boolean },
  stockQuantity: string,
): void {
  if (warehouse.isDefault) {
    throw new DefaultWarehouseCannotBeDeactivatedError();
  }
  if (!new DECIMAL(stockQuantity).isZero()) {
    throw new WarehouseHasStockError();
  }
}
