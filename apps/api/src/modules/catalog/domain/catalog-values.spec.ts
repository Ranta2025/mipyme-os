import { describe, expect, it } from 'vitest';
import {
  BARCODE_CODE_MAX_LENGTH,
  CATEGORY_NAME_MAX_LENGTH,
  PRODUCT_NAME_MAX_LENGTH,
  PRODUCT_SKU_MAX_LENGTH,
  UNIT_NAME_MAX_LENGTH,
  UNIT_SYMBOL_MAX_LENGTH,
  assertBarcodeCode,
  assertCategoryName,
  assertProductName,
  assertProductSku,
  assertUnitName,
  assertUnitSymbol,
  normalizeCatalogText,
} from './catalog-values';
import { CatalogValidationError } from './catalog-errors';

/**
 * Bounds and normalizations of the catalog values (S8-S11). They live here once
 * so the API refuses a value with the Spanish message of the contract and its
 * field, instead of letting PostgreSQL reject it with a 500 — the same way the
 * branch domain does it (decision 0011).
 */

describe('normalization (S8-S11)', () => {
  it('trims what it stores, so " Bebidas" and "Bebidas" are one value', () => {
    expect(normalizeCatalogText('  Bebidas  ')).toBe('Bebidas');
    expect(assertCategoryName('  Bebidas  ')).toBe('Bebidas');
    expect(assertProductSku('  ref-001  ')).toBe('ref-001');
  });
});

describe('category name (S8)', () => {
  it('accepts 1 to 80 characters after trimming', () => {
    expect(CATEGORY_NAME_MAX_LENGTH).toBe(80);
    expect(assertCategoryName('Bebidas')).toBe('Bebidas');
    expect(assertCategoryName('a'.repeat(80))).toHaveLength(80);
  });

  it('refuses a blank, a too long and a control character', () => {
    expect(() => assertCategoryName('   ')).toThrow(/obligatorio/i);
    expect(() => assertCategoryName('a'.repeat(81))).toThrow(/80 caracteres/i);
    // PostgreSQL cannot store a NUL and the driver would reject the statement.
    expect(() => assertCategoryName('Bebi\u0000das')).toThrow(/caracteres no válidos/i);
  });

  it('names the field that failed, so the form can show the message next to it', () => {
    try {
      assertCategoryName('');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(CatalogValidationError);
      expect((error as CatalogValidationError).field).toBe('name');
    }
  });
});

describe('unit name and symbol (S9)', () => {
  it('accepts the everyday units and their symbols', () => {
    expect(UNIT_NAME_MAX_LENGTH).toBe(40);
    expect(UNIT_SYMBOL_MAX_LENGTH).toBe(10);
    expect(assertUnitName('Unidad')).toBe('Unidad');
    expect(assertUnitSymbol('u')).toBe('u');
    expect(assertUnitSymbol('kg')).toBe('kg');
  });

  it('refuses a blank, a too long and a control character in either one', () => {
    expect(() => assertUnitName(' ')).toThrow(/obligatorio/i);
    expect(() => assertUnitName('a'.repeat(41))).toThrow(/40 caracteres/i);
    expect(() => assertUnitSymbol('')).toThrow(/obligatorio/i);
    expect(() => assertUnitSymbol('a'.repeat(11))).toThrow(/10 caracteres/i);
    expect(() => assertUnitSymbol('k\u0000g')).toThrow(/caracteres no válidos/i);
  });
});

describe('product name and SKU (S10)', () => {
  it('accepts a SKU of letters, numbers, point, hyphen and underscore', () => {
    expect(PRODUCT_SKU_MAX_LENGTH).toBe(40);
    for (const sku of ['REF-001', 'a.b_c', '7591234567890']) {
      expect(assertProductSku(sku)).toBe(sku);
    }
  });

  it('refuses a SKU with a space, a slash or a control character', () => {
    for (const sku of ['REF 001', 'REF/001', 'REF\u0000001']) {
      expect(() => assertProductSku(sku), sku).toThrow(/SKU/i);
    }
    expect(() => assertProductSku('')).toThrow(/obligatorio/i);
    expect(() => assertProductSku('a'.repeat(41))).toThrow(/40 caracteres/i);
  });

  it('accepts a product name of up to 120 characters and refuses an empty one', () => {
    expect(PRODUCT_NAME_MAX_LENGTH).toBe(120);
    expect(assertProductName('Refresco de cola 1.5 L')).toBe('Refresco de cola 1.5 L');
    expect(assertProductName('a'.repeat(120))).toHaveLength(120);
    expect(() => assertProductName('  ')).toThrow(/obligatorio/i);
    expect(() => assertProductName('a'.repeat(121))).toThrow(/120 caracteres/i);
  });
});

describe('barcode (S11)', () => {
  it('accepts digits and the usual internal codes', () => {
    expect(BARCODE_CODE_MAX_LENGTH).toBe(64);
    expect(assertBarcodeCode('7591234567890')).toBe('7591234567890');
    expect(assertBarcodeCode('CAJA-12')).toBe('CAJA-12');
  });

  it('refuses a blank, a too long or a control character, and keeps the code exact', () => {
    expect(() => assertBarcodeCode('')).toThrow(/obligatorio/i);
    expect(() => assertBarcodeCode('a'.repeat(65))).toThrow(/64 caracteres/i);
    expect(() => assertBarcodeCode('759\u0000123')).toThrow(/caracteres no válidos/i);
    // Unlike a SKU, a code is not case folded: two codes differing in case are
    // two different codes, and the column is unique on the exact value.
    expect(assertBarcodeCode('AbC')).toBe('AbC');
  });
});
