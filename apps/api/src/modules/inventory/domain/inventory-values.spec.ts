import { describe, expect, it } from 'vitest';
import { INVENTORY_ERROR_MESSAGES, INVENTORY_VALIDATION_MESSAGES } from '@mipyme-os/contracts';
import {
  assertCostCurrency,
  assertDocumentReasonValue,
  assertPositiveQuantity,
  assertRequiredId,
  assertUnitCost,
  parseInventoryDecimal,
} from './inventory-values';

/**
 * Exact decimals, currencies and texts of the inventory block (S17-S21).
 *
 * The migration's check constraints hold the same bounds; these rules refuse first,
 * with the Spanish message and the field of the contract, so a value PostgreSQL
 * cannot store never becomes a 500.
 */

describe('the exact decimals of the inventory block (S6, S18, S19)', () => {
  it('returns the plain decimal and refuses a number or a non-decimal', () => {
    expect(parseInventoryDecimal(' 0012.30 ', 'quantity')).toBe('12.3');
    expect(parseInventoryDecimal('1e3', 'unitCost')).toBe('1000');
    // A `number` lost its exactness upstream, so it is refused before it is parsed.
    expect(() => parseInventoryDecimal(12, 'quantity')).toThrow(
      INVENTORY_VALIDATION_MESSAGES.quantityInvalid,
    );
    expect(() => parseInventoryDecimal('1,5', 'unitCost')).toThrow(
      INVENTORY_VALIDATION_MESSAGES.unitCostInvalid,
    );
    expect(() => parseInventoryDecimal(undefined, 'quantity')).toThrow(
      INVENTORY_VALIDATION_MESSAGES.quantityRequired,
    );
  });

  it('keeps a quantity greater than zero with at most four decimal places (S18)', () => {
    expect(assertPositiveQuantity('2.5')).toBe('2.5');
    expect(() => assertPositiveQuantity('-2.5')).toThrow(
      INVENTORY_ERROR_MESSAGES.quantityNotPositive,
    );
    expect(() => assertPositiveQuantity('2.55555')).toThrow(
      INVENTORY_VALIDATION_MESSAGES.quantityScale,
    );
  });

  it('keeps a quantity inside the 14 integer digits of numeric(18,4) (S18)', () => {
    // `numeric(18,4)` keeps 14 integer digits; a larger quantity would be a 500.
    expect(assertPositiveQuantity('12345678901234')).toBe('12345678901234');
    expect(assertPositiveQuantity('12345678901234.5678')).toBe('12345678901234.5678');
    expect(() => assertPositiveQuantity('123456789012345')).toThrow(
      INVENTORY_VALIDATION_MESSAGES.quantityInvalid,
    );
    expect(() => assertPositiveQuantity('1e14')).toThrow(
      INVENTORY_VALIDATION_MESSAGES.quantityInvalid,
    );
  });

  it('refuses a huge exponent or a long literal before building a Decimal (S6)', () => {
    // `1e999999999` used to expand to a billion digits before any magnitude check.
    for (const value of ['1e999999999', '1e-999999999', '1e31', '9'.repeat(41)]) {
      expect(() => parseInventoryDecimal(value, 'quantity'), value).toThrow(
        INVENTORY_VALIDATION_MESSAGES.quantityInvalid,
      );
      expect(() => parseInventoryDecimal(value, 'unitCost'), value).toThrow(
        INVENTORY_VALIDATION_MESSAGES.unitCostInvalid,
      );
    }
    // A plain decimal inside the bounds still parses, exponent included.
    expect(parseInventoryDecimal('1e3', 'quantity')).toBe('1000');
    expect(parseInventoryDecimal('1e-3', 'quantity')).toBe('0.001');
  });

  it('keeps a cost inside the 16 integer digits of numeric(24,8) (S19)', () => {
    expect(assertUnitCost('1234567890123456')).toBe('1234567890123456');
    expect(() => assertUnitCost('12345678901234567')).toThrow(
      INVENTORY_VALIDATION_MESSAGES.unitCostInvalid,
    );
  });
});

describe('the currency of a cost (S19)', () => {
  it('accepts only the kernel set, compared without case and trimmed', () => {
    expect(assertCostCurrency('CUP')).toBe('CUP');
    expect(assertCostCurrency(' usd ')).toBe('USD');
    expect(() => assertCostCurrency('XXX')).toThrow(INVENTORY_ERROR_MESSAGES.invalidCurrency);
    // A number is not a currency code: `numeric` never carries one (S6).
    expect(() => assertCostCurrency(840)).toThrow(INVENTORY_ERROR_MESSAGES.invalidCurrency);
  });
});

describe('the texts of a warehouse and of a document (S17, S21)', () => {
  it('keeps the reason of a document trimmed, bounded and optional', () => {
    expect(assertDocumentReasonValue('  Compra a proveedor  ')).toBe('Compra a proveedor');
    expect(assertDocumentReasonValue(null)).toBeNull();
    expect(assertDocumentReasonValue(undefined)).toBeNull();
    expect(assertDocumentReasonValue('   ')).toBeNull();
    expect(() => assertDocumentReasonValue('a'.repeat(201))).toThrow(
      INVENTORY_VALIDATION_MESSAGES.documentReasonTooLong,
    );
    expect(() => assertDocumentReasonValue('Compra\u0000')).toThrow(
      INVENTORY_VALIDATION_MESSAGES.documentReasonInvalid,
    );
  });

  it('requires the ids a body names, trimmed', () => {
    expect(
      assertRequiredId(' b1 ', INVENTORY_VALIDATION_MESSAGES.warehouseBranchRequired, 'branchId'),
    ).toBe('b1');
    for (const value of ['', '   ', null, 7]) {
      expect(
        () =>
          assertRequiredId(
            value,
            INVENTORY_VALIDATION_MESSAGES.warehouseBranchRequired,
            'branchId',
          ),
        String(value),
      ).toThrow(INVENTORY_VALIDATION_MESSAGES.warehouseBranchRequired);
    }
  });
});
