import { describe, expect, it } from 'vitest';
import {
  API_V1_BASE_PATH,
  CATALOG_AUDIT_EVENTS,
  CATALOG_ERROR_CODES,
  CATALOG_ERROR_MESSAGES,
  CATALOG_PAGE_DEFAULT_LIMIT,
  CATALOG_PAGE_MAX_LIMIT,
  CATALOG_PATHS,
  CATALOG_PRODUCT_TYPES,
  CATALOG_TRACKING_MODES,
  CATALOG_VALIDATION_MESSAGES,
  catalogBarcodeLookupPath,
  catalogBarcodePath,
  catalogCategoryPath,
  catalogProductBarcodesPath,
  catalogProductPath,
  catalogUnitConversionsPath,
  catalogUnitPath,
  type BarcodeSummary,
  type CategorySummary,
  type ProductSummary,
  type UnitConversionSummary,
  type UnitSummary,
} from './index.js';

/**
 * Catalog contracts (S8-S12): the closed sets, the stable codes and the paths
 * the API and the panel share. A wrong cell here is a security or wiring bug in
 * two surfaces at once, so the values are checked against the specification.
 */

describe('catalog product type and tracking mode (S10)', () => {
  it('starts with the only product type of block C1', () => {
    // S10: `stockable` for now; S14 adds services, combos and variants, and the
    // type is a closed set so a value nobody specified cannot travel.
    expect([...CATALOG_PRODUCT_TYPES]).toEqual(['stockable']);
  });

  it('reserves the three tracking modes of S10', () => {
    // Reserved by S10 and set by I1/I2; `none` is the default of the column.
    expect([...CATALOG_TRACKING_MODES]).toEqual(['none', 'lot', 'serial']);
  });
});

describe('catalog error codes (S8-S11)', () => {
  it('names every failure block C1 can answer, with its envelope code', () => {
    expect(CATALOG_ERROR_CODES).toEqual({
      duplicateSku: 'CONFLICT',
      duplicateBarcode: 'CONFLICT',
      duplicateCategoryName: 'CONFLICT',
      categoryCycle: 'CONFLICT',
      conversionInUse: 'CONFLICT',
      unknownCategory: 'NOT_FOUND',
      unknownUnit: 'NOT_FOUND',
      unknownProduct: 'NOT_FOUND',
      unknownBarcode: 'NOT_FOUND',
      invalidQuantity: 'VALIDATION_ERROR',
      forbidden: 'FORBIDDEN',
      validation: 'VALIDATION_ERROR',
    });
  });

  it('gives every code a Spanish message of its own', () => {
    const messages = Object.values(CATALOG_ERROR_MESSAGES);

    // One message per failure, so the API cannot answer a code with no text.
    expect(Object.keys(CATALOG_ERROR_MESSAGES).sort()).toEqual(Object.keys(CATALOG_ERROR_CODES).sort());
    for (const message of messages) {
      expect(message.trim()).not.toBe('');
    }
    // Two failures that share a message cannot be told apart by a screen.
    expect(new Set(messages).size).toBe(messages.length);
  });

  it('keeps the quantity message about whole units in Spanish (S10)', () => {
    // S10: a decimal quantity is allowed only for a product sold by weight.
    expect(CATALOG_ERROR_MESSAGES.invalidQuantity).toContain('decimales');
    expect(CATALOG_VALIDATION_MESSAGES.quantityDecimalNotAllowed).toBe(
      CATALOG_ERROR_MESSAGES.invalidQuantity,
    );
  });

  it('has validation messages for every catalog input, and none empty', () => {
    for (const [name, message] of Object.entries(CATALOG_VALIDATION_MESSAGES)) {
      expect(message.trim(), name).not.toBe('');
    }
  });
});

describe('catalog audit events (S12)', () => {
  it('is a closed set with no duplicates, in the order of the migration check', () => {
    expect(new Set(CATALOG_AUDIT_EVENTS).size).toBe(CATALOG_AUDIT_EVENTS.length);
    expect([...CATALOG_AUDIT_EVENTS]).toEqual([
      'category_created',
      'category_renamed',
      'category_moved',
      'category_deactivated',
      'category_reactivated',
      'unit_created',
      'unit_updated',
      'unit_deactivated',
      'unit_reactivated',
      'unit_conversion_created',
      'product_created',
      'product_updated',
      'product_deactivated',
      'product_reactivated',
      'barcode_created',
      'barcode_deactivated',
    ]);
  });
});

describe('catalog paths', () => {
  it('hangs every endpoint under the versioned base path', () => {
    for (const path of Object.values(CATALOG_PATHS)) {
      expect(path.startsWith(API_V1_BASE_PATH), path).toBe(true);
    }
  });

  it('builds the path of one resource from the id the list returned', () => {
    expect(catalogCategoryPath('c1')).toBe(`${API_V1_BASE_PATH}/catalog/categories/c1`);
    expect(catalogUnitPath('u1')).toBe(`${API_V1_BASE_PATH}/catalog/units/u1`);
    expect(catalogProductPath('p1')).toBe(`${API_V1_BASE_PATH}/catalog/products/p1`);
    expect(catalogBarcodePath('b1')).toBe(`${API_V1_BASE_PATH}/catalog/barcodes/b1`);
    expect(catalogProductBarcodesPath('p1')).toBe(
      `${API_V1_BASE_PATH}/catalog/products/p1/barcodes`,
    );
    expect(catalogUnitConversionsPath('u1')).toBe(`${API_V1_BASE_PATH}/catalog/units/u1/conversions`);
  });

  it('encodes the id, so a value with a slash cannot name another route', () => {
    expect(catalogProductPath('a/b')).toBe(`${API_V1_BASE_PATH}/catalog/products/a%2Fb`);
  });

  it('looks a barcode up by code, never by id (S11)', () => {
    // The lookup is a static path: it is declared before the id route, and the
    // code travels as an encoded query value.
    expect(catalogBarcodeLookupPath('7591234567890')).toBe(
      `${API_V1_BASE_PATH}/catalog/barcodes/lookup?code=7591234567890`,
    );
    expect(catalogBarcodeLookupPath('a&b')).toBe(
      `${API_V1_BASE_PATH}/catalog/barcodes/lookup?code=a%26b`,
    );
  });
});

describe('catalog DTOs carry exact decimal strings (S6, S9)', () => {
  it('types quantities and factors as strings, never as numbers', () => {
    // A compile-time proof that also runs: the values below satisfy the shapes
    // and any `number` in a quantity or a factor field fails `tsc`.
    const unit: UnitSummary = { id: 'u1', name: 'Caja', symbol: 'cj', isActive: true };
    const conversion: UnitConversionSummary = {
      id: 'cv1',
      fromUnitId: 'u2',
      toUnitId: 'u1',
      factor: '12.00000000',
    };
    const category: CategorySummary = {
      id: 'c1',
      name: 'Bebidas',
      parentId: null,
      isActive: true,
    };
    const product: ProductSummary = {
      id: 'p1',
      sku: 'REF-001',
      name: 'Refresco',
      categoryId: 'c1',
      baseUnitId: 'u1',
      baseUnit: unit,
      type: 'stockable',
      trackingMode: 'none',
      soldByWeight: false,
      isActive: true,
    };
    const barcode: BarcodeSummary = {
      id: 'b1',
      code: '7591234567890',
      productId: 'p1',
      unitId: null,
      isActive: true,
    };

    expect([
      typeof conversion.factor,
      typeof product.sku,
      category.parentId,
      barcode.unitId,
    ]).toEqual(['string', 'string', null, null]);
  });
});

describe('catalog list bounds (S7)', () => {
  it('caps a page like the audit trail does', () => {
    expect(CATALOG_PAGE_DEFAULT_LIMIT).toBe(50);
    expect(CATALOG_PAGE_MAX_LIMIT).toBe(200);
    expect(CATALOG_PAGE_MAX_LIMIT).toBeGreaterThan(CATALOG_PAGE_DEFAULT_LIMIT);
  });
});
