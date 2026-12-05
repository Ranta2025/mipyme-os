import { describe, expect, it } from 'vitest';
import { INVENTORY_ERROR_MESSAGES, INVENTORY_VALIDATION_MESSAGES } from '@mipyme-os/contracts';
import {
  DefaultWarehouseCannotBeDeactivatedError,
  InactiveWarehouseCannotBeDefaultError,
  InventoryValidationError,
  WarehouseHasStockError,
} from './inventory-errors';
import {
  assertWarehouseDeactivatable,
  assertWarehouseDefaultable,
  assertWarehouseName,
} from './warehouse';

/**
 * Rules of a warehouse (S17): the name, the single default flag and the
 * deactivation that must not hide stock.
 */

describe('the name of a warehouse (S17)', () => {
  it('is trimmed and keeps 1 to 80 characters', () => {
    expect(assertWarehouseName('  Almacén central  ')).toBe('Almacén central');
    expect(assertWarehouseName('A'.repeat(80))).toHaveLength(80);
  });

  it('refuses an empty, a too long or a non-text name next to its field', () => {
    for (const value of ['', '   ', null, undefined, 12]) {
      expect(() => assertWarehouseName(value), String(value)).toThrow(
        INVENTORY_VALIDATION_MESSAGES.warehouseNameRequired,
      );
    }
    expect(() => assertWarehouseName('A'.repeat(81))).toThrow(
      INVENTORY_VALIDATION_MESSAGES.warehouseNameTooLong,
    );
    // A control character cannot be stored by PostgreSQL's `text`, so the domain
    // refuses it before the driver does.
    expect(() => assertWarehouseName('Almacén\u0000')).toThrow(
      INVENTORY_VALIDATION_MESSAGES.warehouseNameInvalid,
    );
    try {
      assertWarehouseName('');
      throw new Error('el nombre vacío tenía que ser rechazado');
    } catch (error) {
      expect(error).toBeInstanceOf(InventoryValidationError);
      expect((error as InventoryValidationError).field).toBe('name');
    }
  });
});

describe('the default warehouse (S17)', () => {
  it('can only be an active warehouse', () => {
    expect(() => assertWarehouseDefaultable({ isActive: true })).not.toThrow();
    expect(() => assertWarehouseDefaultable({ isActive: false })).toThrow(
      InactiveWarehouseCannotBeDefaultError,
    );
    expect(() => assertWarehouseDefaultable({ isActive: false })).toThrow(
      INVENTORY_ERROR_MESSAGES.inactiveWarehouseCannotBeDefault,
    );
  });
});

describe('deactivating a warehouse (S17)', () => {
  it('accepts an empty warehouse that is not the default one', () => {
    expect(() =>
      assertWarehouseDeactivatable({ isDefault: false }, '0.0000'),
    ).not.toThrow();
  });

  it('refuses the default warehouse, so the flag always names a usable one', () => {
    expect(() => assertWarehouseDeactivatable({ isDefault: true }, '0')).toThrow(
      DefaultWarehouseCannotBeDeactivatedError,
    );
    expect(() => assertWarehouseDeactivatable({ isDefault: true }, '0')).toThrow(
      INVENTORY_ERROR_MESSAGES.defaultWarehouseCannotBeDeactivated,
    );
  });

  it('refuses a warehouse that still holds stock, including negative stock (S17, S23)', () => {
    expect(() => assertWarehouseDeactivatable({ isDefault: false }, '2')).toThrow(
      WarehouseHasStockError,
    );
    expect(() => assertWarehouseDeactivatable({ isDefault: false }, '0.5')).toThrow(
      INVENTORY_ERROR_MESSAGES.warehouseHasStock,
    );
    // A negative balance is a debt of stock as well: the warehouse still has
    // movements to reconcile.
    expect(() => assertWarehouseDeactivatable({ isDefault: false }, '-1')).toThrow(
      WarehouseHasStockError,
    );
  });
});
