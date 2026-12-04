import { describe, expect, it } from 'vitest';
import { CatalogValidationError } from './catalog-errors';
import {
  BarcodeVariantNotAllowedError,
  BarcodeVariantRequiredError,
  VariantRequiresStockableProductError,
} from './catalog-errors';
import {
  VARIANT_ATTRIBUTES_MAX,
  VARIANT_ATTRIBUTE_TEXT_MAX_LENGTH,
  VARIANT_NAME_MAX_LENGTH,
  assertBarcodeVariant,
  assertVariantName,
  assertVariantSku,
  assertVariantsAllowed,
  normalizeVariantAttributes,
  variantAttributesKey,
  variantAttributesText,
} from './variant';

/**
 * Variants of a product (S30, S31).
 *
 * The rules live here once so the API refuses a body with the Spanish message of
 * the contract and the field it belongs to, instead of letting PostgreSQL reject
 * the row: the check constraint only proves the column holds an object with 1 to
 * 5 keys, not that the combination is unique per product.
 */

describe('variant attributes (S30)', () => {
  it('trims every name and every value', () => {
    expect(normalizeVariantAttributes({ ' Talla ': ' M ', Color: ' Rojo' })).toEqual({
      Talla: 'M',
      Color: 'Rojo',
    });
  });

  it('accepts 1 to 5 attributes, each text between 1 and 40 characters', () => {
    expect(VARIANT_ATTRIBUTES_MAX).toBe(5);
    expect(VARIANT_ATTRIBUTE_TEXT_MAX_LENGTH).toBe(40);

    expect(normalizeVariantAttributes({ Talla: 'M' })).toEqual({ Talla: 'M' });
    const five = normalizeVariantAttributes({
      a: '1',
      b: '2',
      c: '3',
      d: '4',
      e: '5',
    });
    expect(Object.keys(five)).toHaveLength(5);

    const long = 'a'.repeat(40);
    expect(normalizeVariantAttributes({ [long]: 'b'.repeat(40) })).toEqual({
      [long]: 'b'.repeat(40),
    });
  });

  it('refuses a map that is not a plain object of strings', () => {
    for (const invalid of [null, undefined, 'Talla=M', ['M'], 5, { Talla: 5 }, { Talla: null }]) {
      expect(() => normalizeVariantAttributes(invalid), JSON.stringify(invalid)).toThrow(
        CatalogValidationError,
      );
    }
  });

  it('refuses an empty map, more than 5 attributes and an empty name or value', () => {
    expect(() => normalizeVariantAttributes({})).toThrow(/al menos un atributo/i);
    expect(() =>
      normalizeVariantAttributes({ a: '1', b: '2', c: '3', d: '4', e: '5', f: '6' }),
    ).toThrow(/5 atributos/i);
    expect(() => normalizeVariantAttributes({ '  ': 'M' })).toThrow(/nombre del atributo/i);
    expect(() => normalizeVariantAttributes({ Talla: '  ' })).toThrow(/valor del atributo/i);
  });

  it('refuses a name or a value longer than 40 characters', () => {
    expect(() => normalizeVariantAttributes({ ['a'.repeat(41)]: 'M' })).toThrow(/40 caracteres/i);
    expect(() => normalizeVariantAttributes({ Talla: 'b'.repeat(41) })).toThrow(/40 caracteres/i);
  });

  it('refuses a repeated attribute, because the map would hide one of them', () => {
    // JSON keys are case sensitive, so `Talla` and `talla` fit in one object but
    // are the same attribute to a person and to the canonical key.
    expect(() => normalizeVariantAttributes({ Talla: 'M', talla: 'S' })).toThrow(/repetido/i);
  });

  it('refuses a control character, which PostgreSQL could not store', () => {
    expect(() => normalizeVariantAttributes({ Talla: 'M\u0000' })).toThrow(
      /caracteres no válidos/i,
    );
  });

  it('names the attributes field, so the form shows the message next to it', () => {
    try {
      normalizeVariantAttributes({});
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(CatalogValidationError);
      expect((error as CatalogValidationError).field).toBe('attributes');
    }
  });
});

describe('canonical attribute key (S30)', () => {
  it('does not depend on the order the attributes arrive in', () => {
    const one = variantAttributesKey({ Talla: 'M', Color: 'Rojo' });
    const other = variantAttributesKey({ Color: 'Rojo', Talla: 'M' });

    expect(one).toBe(other);
  });

  it('ignores case and spacing, because the combination is unique ignoring case', () => {
    expect(variantAttributesKey({ Talla: 'M' })).toBe(variantAttributesKey({ talla: 'm' }));
    expect(variantAttributesKey(normalizeVariantAttributes({ ' Talla ': ' M ' }))).toBe(
      variantAttributesKey({ talla: 'm' }),
    );
  });

  it('tells two different combinations apart, separators included', () => {
    // A value holding the separator of a hand-made key must not collide with two
    // attributes: the canonical form is JSON, so it is escaped by construction.
    const one = variantAttributesKey({ Talla: 'M', Color: 'Rojo' });
    const other = variantAttributesKey({ Talla: 'M Rojo' });

    expect(one).not.toBe(other);
    expect(variantAttributesKey({ a: 'b|c' })).not.toBe(variantAttributesKey({ a: 'b', c: '' }));
  });

  it('is lower case and stable, so it can be the unique column of a product', () => {
    const key = variantAttributesKey({ Talla: 'M', Color: 'Rojo' });

    expect(key).toBe(key.toLowerCase());
    expect(key).toBe(variantAttributesKey({ color: 'rojo', talla: 'm' }));
  });
});

describe('variant name and SKU (S30)', () => {
  it('trims a name of 1 to 120 characters', () => {
    expect(VARIANT_NAME_MAX_LENGTH).toBe(120);
    expect(assertVariantName('  M / Rojo ')).toBe('M / Rojo');
    expect(() => assertVariantName('   ')).toThrow(/obligatorio/i);
    expect(() => assertVariantName('a'.repeat(121))).toThrow(/120 caracteres/i);
  });

  it('keeps the SKU rules of the product: trimmed, 40 characters, same character set', () => {
    expect(assertVariantSku('  ref-001-m  ')).toBe('ref-001-m');
    expect(() => assertVariantSku('')).toThrow(/SKU es obligatorio/i);
    expect(() => assertVariantSku('a'.repeat(41))).toThrow(/40 caracteres/i);
    expect(() => assertVariantSku('REF 001')).toThrow(/solo admite letras/i);
  });
});

describe('which product can have variants (S30)', () => {
  it('accepts a stockable product and refuses a service or a combo', () => {
    expect(() => assertVariantsAllowed({ type: 'stockable' })).not.toThrow();

    for (const type of ['service', 'combo'] as const) {
      expect(() => assertVariantsAllowed({ type }), type).toThrow(
        VariantRequiresStockableProductError,
      );
    }
    expect(() => assertVariantsAllowed({ type: 'service' })).toThrow(/almacenable/i);
  });
});

describe('the variant of a barcode (S31)', () => {
  it('is required when the product has variants', () => {
    expect(() =>
      assertBarcodeVariant({ variantId: null, productHasVariants: true, variantExists: false }),
    ).toThrow(BarcodeVariantRequiredError);
    expect(() =>
      assertBarcodeVariant({ variantId: 'v1', productHasVariants: true, variantExists: true }),
    ).not.toThrow();
  });

  it('is refused when the product has no variants', () => {
    expect(() =>
      assertBarcodeVariant({ variantId: 'v1', productHasVariants: false, variantExists: true }),
    ).toThrow(BarcodeVariantNotAllowedError);
    expect(() =>
      assertBarcodeVariant({ variantId: null, productHasVariants: false, variantExists: false }),
    ).not.toThrow();
  });

  it('must name a variant of that product', () => {
    // The variant id is resolved inside the product before this point, so an id
    // that does not exist there is the 404 of the contract.
    expect(() =>
      assertBarcodeVariant({ variantId: 'v9', productHasVariants: true, variantExists: false }),
    ).toThrow(/variante/i);
  });
});

describe('the deterministic text of the attributes (S30, S33)', () => {
  it('sorts the names, so the same map is the same text in any order', () => {
    const one = { ' Talla ': 'M', Color: 'Rojo' };
    expect(variantAttributesText(normalizeVariantAttributes(one))).toBe(
      '{"Color":"Rojo","Talla":"M"}',
    );
    expect(variantAttributesText({ Color: 'Rojo', Talla: 'M' })).toBe(
      variantAttributesText({ Talla: 'M', Color: 'Rojo' }),
    );
    // The case of the names is kept: the trail shows what the person wrote.
    expect(variantAttributesText({ talla: 'M', Color: 'Rojo' })).toBe(
      '{"Color":"Rojo","talla":"M"}',
    );
  });
});
