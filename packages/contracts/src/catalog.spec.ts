import { describe, expect, it } from 'vitest';
import {
  API_V1_BASE_PATH,
  CATALOG_AUDIT_EVENTS,
  CATALOG_AUDIT_TARGET_KINDS,
  CATALOG_COMBO_COMPONENTS_MAX,
  CATALOG_ERROR_CODES,
  CATALOG_ERROR_MESSAGES,
  CATALOG_PAGE_DEFAULT_LIMIT,
  CATALOG_PAGE_MAX_LIMIT,
  CATALOG_PATHS,
  CATALOG_PRODUCT_TYPES,
  CATALOG_TRACKING_MODES,
  CATALOG_VALIDATION_FIELD_BY_MESSAGE,
  CATALOG_VALIDATION_MESSAGES,
  CATALOG_VARIANT_ATTRIBUTES_MAX,
  CATALOG_VARIANT_ATTRIBUTE_TEXT_MAX_LENGTH,
  catalogBarcodeLookupPath,
  catalogBarcodePath,
  catalogCategoryPath,
  catalogProductBarcodesPath,
  catalogProductComboPath,
  catalogProductPath,
  catalogUnitConversionsPath,
  catalogUnitPath,
  type BarcodeSummary,
  type CategorySummary,
  type ComboComponentSummary,
  type ComboSummary,
  type ProductSummary,
  type UnitConversionSummary,
  type UnitSummary,
  type VariantSummary,
} from './index.js';

/**
 * Catalog contracts (S8-S12): the closed sets, the stable codes and the paths
 * the API and the panel share. A wrong cell here is a security or wiring bug in
 * two surfaces at once, so the values are checked against the specification.
 */

describe('catalog product type and tracking mode (S10, S14)', () => {
  it('offers the three kinds of block C2 and no other (S14)', () => {
    // S10 fixed `stockable`; S14 adds the service and the combo, and the type
    // stays a closed set so a kind nobody implemented cannot travel or be stored.
    expect([...CATALOG_PRODUCT_TYPES]).toEqual(['stockable', 'service', 'combo']);
  });

  it('is the same list the migration check lists, in the same order (S14, S34)', () => {
    // The migration drops and recreates `catalog_product_type_check` from this
    // list: a kind present here and missing there would be a 500.
    expect(CATALOG_PRODUCT_TYPES).toHaveLength(3);
    expect(CATALOG_PRODUCT_TYPES).toContain('stockable');
    expect(CATALOG_PRODUCT_TYPES).toContain('service');
    expect(CATALOG_PRODUCT_TYPES).toContain('combo');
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
      serviceWithTrackingMode: 'VALIDATION_ERROR',
      variantRequiresStockableProduct: 'VALIDATION_ERROR',
      duplicateVariantCombination: 'CONFLICT',
      unknownVariant: 'NOT_FOUND',
      barcodeVariantRequired: 'VALIDATION_ERROR',
      barcodeVariantNotAllowed: 'VALIDATION_ERROR',
      comboComponentsRequired: 'VALIDATION_ERROR',
      comboComponentsTooMany: 'VALIDATION_ERROR',
      comboNesting: 'VALIDATION_ERROR',
      comboSelfReference: 'VALIDATION_ERROR',
      componentVariantRequired: 'VALIDATION_ERROR',
      componentVariantNotAllowed: 'VALIDATION_ERROR',
      duplicateComboComponent: 'VALIDATION_ERROR',
      notAComboProduct: 'CONFLICT',
      productTypeChange: 'CONFLICT',
      barcodeUnitNotAllowed: 'VALIDATION_ERROR',
      variantlessBarcode: 'CONFLICT',
      variantlessComboComponent: 'CONFLICT',
      fractionalComboQuantity: 'CONFLICT',
      productHasStock: 'CONFLICT',
    });
  });

  it('keeps the SKU conflict of a product for the variants as well (S30)', () => {
    // S30 puts a variant SKU in the same namespace as the product SKUs, so a
    // variant that repeats one is the same 409 with the same sentence.
    expect(CATALOG_ERROR_CODES.duplicateSku).toBe('CONFLICT');
    expect(CATALOG_ERROR_MESSAGES.duplicateSku).toMatch(/SKU/i);
  });

  it('answers the C2 failures with their own sentence (S29-S32)', () => {
    // Each failure has its own text: two failures sharing one message could not
    // be told apart by a person, and S29-S32 spell them out one by one.
    expect(CATALOG_ERROR_MESSAGES.serviceWithTrackingMode).toMatch(/servicio/i);
    expect(CATALOG_ERROR_MESSAGES.variantRequiresStockableProduct).toMatch(/almacenable/i);
    expect(CATALOG_ERROR_MESSAGES.duplicateVariantCombination).toMatch(/combinación/i);
    expect(CATALOG_ERROR_MESSAGES.unknownVariant).toMatch(/variante/i);
    expect(CATALOG_ERROR_MESSAGES.barcodeVariantRequired).toMatch(/variante/i);
    expect(CATALOG_ERROR_MESSAGES.barcodeVariantNotAllowed).toMatch(/variante/i);
    expect(CATALOG_ERROR_MESSAGES.comboComponentsRequired).toMatch(/componente/i);
    expect(CATALOG_ERROR_MESSAGES.comboComponentsTooMany).toMatch(/50/);
    expect(CATALOG_ERROR_MESSAGES.comboNesting).toMatch(/combo/i);
    expect(CATALOG_ERROR_MESSAGES.comboSelfReference).toMatch(/sí mismo/i);
    expect(CATALOG_ERROR_MESSAGES.componentVariantRequired).toMatch(/variante/i);
    expect(CATALOG_ERROR_MESSAGES.componentVariantNotAllowed).toMatch(/variante/i);
    expect(CATALOG_ERROR_MESSAGES.duplicateComboComponent).toMatch(/ya está/i);
    expect(CATALOG_ERROR_MESSAGES.notAComboProduct).toMatch(/no es un combo/i);
    expect(CATALOG_ERROR_MESSAGES.productTypeChange).toMatch(/tipo/i);
    expect(CATALOG_ERROR_MESSAGES.barcodeUnitNotAllowed).toMatch(/unidad base/i);
    expect(CATALOG_ERROR_MESSAGES.variantlessBarcode).toMatch(/sin variante/i);
    expect(CATALOG_ERROR_MESSAGES.variantlessComboComponent).toMatch(/combo sin variante/i);
    expect(CATALOG_ERROR_MESSAGES.fractionalComboQuantity).toMatch(/decimales/i);
  });

  it('refuses a product with stock from losing its base unit or weight rule (S23)', () => {
    // The guard the inventory module answers through its own port: the catalog
    // never imports inventory, it asks and refuses with this sentence.
    expect(CATALOG_ERROR_CODES.productHasStock).toBe('CONFLICT');
    expect(CATALOG_ERROR_MESSAGES.productHasStock).toMatch(/existencias/i);
    expect(CATALOG_VALIDATION_FIELD_BY_MESSAGE[CATALOG_ERROR_MESSAGES.productHasStock]).toBe(
      'baseUnitId',
    );
  });

  it('gives every code a Spanish message of its own', () => {
    const messages = Object.values(CATALOG_ERROR_MESSAGES);

    // One message per failure, so the API cannot answer a code with no text.
    expect(Object.keys(CATALOG_ERROR_MESSAGES).sort()).toEqual(
      Object.keys(CATALOG_ERROR_CODES).sort(),
    );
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
      'variant_created',
      'variant_updated',
      'variant_deactivated',
      'variant_reactivated',
      'combo_components_replaced',
      // S16, S39: block C3 records every change of a list and of a price.
      'price_list_created',
      'price_list_renamed',
      'price_list_default_changed',
      'price_list_deactivated',
      'price_list_reactivated',
      'price_set',
      'price_ended',
    ]);
  });

  it('names the nine target kinds of the catalog (S12, S33, S39)', () => {
    // S33 adds the variant and the combo as audit targets: the components of a
    // combo are recorded against the combo product itself. S39 adds the price
    // list and the price of block C3.
    expect([...CATALOG_AUDIT_TARGET_KINDS]).toEqual([
      'category',
      'unit',
      'unit_conversion',
      'product',
      'barcode',
      'variant',
      'combo',
      'price_list',
      'price',
    ]);
  });
});

describe('variants and combos of block C2 (S29-S32)', () => {
  it('bounds the attribute map of a variant: 1 to 5 attributes of at most 40 characters (S30)', () => {
    expect(CATALOG_VARIANT_ATTRIBUTES_MAX).toBe(5);
    expect(CATALOG_VARIANT_ATTRIBUTE_TEXT_MAX_LENGTH).toBe(40);
  });

  it('bounds the list of components of a combo (S32)', () => {
    expect(CATALOG_COMBO_COMPONENTS_MAX).toBe(50);
  });

  it('describes a variant with its own SKU, name, attributes and active state (S30)', () => {
    const variant: VariantSummary = {
      id: 'v1',
      productId: 'p1',
      sku: 'REF-001-M-ROJO',
      name: 'M / Rojo',
      attributes: { Talla: 'M', Color: 'Rojo' },
      isActive: true,
    };

    expect(variant.attributes['Talla']).toBe('M');
    expect(typeof variant.sku).toBe('string');
  });

  it('shows each combo component with the name and SKU of what it names (S32, S33)', () => {
    const component: ComboComponentSummary = {
      productId: 'p2',
      variantId: 'v2',
      quantity: '2.0000',
      name: 'Camisa / M',
      sku: 'CAM-M',
      isActive: false,
    };
    const combo: ComboSummary = { productId: 'p1', components: [component] };

    // S33: a deactivated component is reported, not hidden.
    expect(combo.components[0]?.isActive).toBe(false);
    expect(typeof component.quantity).toBe('string');
  });

  it('carries the variant of a barcode and returns it in the lookup (S31)', () => {
    const barcode: BarcodeSummary = {
      id: 'b1',
      code: '7591234567890',
      productId: 'p1',
      unitId: null,
      variantId: 'v1',
      isActive: true,
    };
    const withoutVariant: BarcodeSummary = { ...barcode, variantId: null };

    expect(barcode.variantId).toBe('v1');
    expect(withoutVariant.variantId).toBeNull();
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
    expect(catalogUnitConversionsPath('u1')).toBe(
      `${API_V1_BASE_PATH}/catalog/units/u1/conversions`,
    );
    expect(catalogProductComboPath('p1')).toBe(`${API_V1_BASE_PATH}/catalog/products/p1/combo`);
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
      variantId: null,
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
