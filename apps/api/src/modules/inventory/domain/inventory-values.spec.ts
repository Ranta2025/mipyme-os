import { describe, expect, it } from 'vitest';
import {
  INVENTORY_ERROR_MESSAGES,
  INVENTORY_VALIDATION_MESSAGES,
} from '@mipyme-os/contracts';
import {
  assertCostCurrency,
  assertDocumentReasonValue,
  assertPositiveQuantity,
  assertRequiredId,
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
    // `numeric(24,8)` keeps 16 integer digits: more would be a 500, not a refusal.
    expect(() => assertPositiveQuantity('12345678901234567')).not.toThrow();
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
