import { CatalogValidationError } from './catalog-errors';
import { describe, expect, it } from 'vitest';
import {
  CATALOG_QUANTITY_MAX_SCALE,
  assertPositiveFactor,
  assertQuantityForProduct,
  convertQuantity,
  parseCatalogDecimal,
} from './quantity';
import { InvalidQuantityError, UnknownUnitError } from './catalog-errors';

/**
 * S9 and S10: factors are exact decimals greater than zero, quantities are exact
 * decimals stored in the base unit, and only a product sold by weight accepts a
 * decimal quantity. A `number` never enters: the domain refuses it, so a JSON
 * body cannot smuggle a float into a `numeric` column.
 */

describe('factor of a unit conversion (S9)', () => {
  it('refuses a factor that does not fit numeric(18,8) instead of failing in the database', () => {
    expect(assertPositiveFactor('9999999999.99999999')).toBe('9999999999.99999999');
    expect(() => assertPositiveFactor('12345678901')).toThrow(CatalogValidationError);
  });

  it('keeps the exact decimal as written', () => {
    expect(assertPositiveFactor('12')).toBe('12');
    expect(assertPositiveFactor('0.45359237')).toBe('0.45359237');
    expect(assertPositiveFactor(' 2.5 ')).toBe('2.5');
  });

  it('refuses zero, a negative factor and a value that is not a decimal', () => {
    for (const invalid of ['0', '0.000', '-3', '', ' ', 'doce', '1,5', '0x10', '1/3', 'NaN']) {
      expect(() => assertPositiveFactor(invalid), invalid).toThrow(/factor/i);
    }
  });

  it('refuses a JavaScript number, even a whole one (S6)', () => {
    // The parameter is `unknown` on purpose: the domain, not the compiler, is
    // what refuses a number here.
    expect(() => assertPositiveFactor(12)).toThrow(/factor/i);
  });

  it('refuses a factor with more decimals than a numeric(18,8) column holds', () => {
    expect(assertPositiveFactor('1.00000000')).toBe('1');
    expect(() => assertPositiveFactor('1.000000001')).toThrow(/decimales/i);
  });
});

describe('quantity of a product (S9, S10)', () => {
  it('accepts a whole quantity for any product', () => {
    expect(assertQuantityForProduct('3', { soldByWeight: false })).toBe('3');
    expect(assertQuantityForProduct('3', { soldByWeight: true })).toBe('3');
  });

  it('accepts a decimal quantity only for a product sold by weight (S10)', () => {
    expect(assertQuantityForProduct('1.75', { soldByWeight: true })).toBe('1.75');
    expect(() => assertQuantityForProduct('1.75', { soldByWeight: false })).toThrow(
      InvalidQuantityError,
    );
    // The message is the one the contract shows next to the field.
    expect(() => assertQuantityForProduct('1.5', { soldByWeight: false })).toThrow(
      /admite cantidades decimales|admiten cantidades decimales/i,
    );
  });

  it('treats 3.00 as a whole quantity, because the value is what counts', () => {
    expect(assertQuantityForProduct('3.0000', { soldByWeight: false })).toBe('3');
  });

  it('refuses a zero or negative quantity and a quantity that is not a decimal', () => {
    for (const invalid of ['0', '-1', '', 'uno', '1,5']) {
      expect(() => assertQuantityForProduct(invalid, { soldByWeight: true }), invalid).toThrow(
        /cantidad/i,
      );
    }
  });

  it('refuses more decimals than a numeric(18,4) column holds', () => {
    expect(CATALOG_QUANTITY_MAX_SCALE).toBe(4);
    expect(assertQuantityForProduct('1.2345', { soldByWeight: true })).toBe('1.2345');
    expect(() => assertQuantityForProduct('1.23456', { soldByWeight: true })).toThrow(/decimales/i);
  });
});

describe('quantity in the base unit (S9)', () => {
  it('multiplies exactly and keeps every stored digit', () => {
    // A box of 12 with 3 boxes is 36 units: exact, and no float rounding.
    expect(convertQuantity('3', '12')).toBe('36');
    expect(convertQuantity('0.5', '12')).toBe('6');
    expect(convertQuantity('2.5', '0.45359237')).toBe('1.133980925');
  });

  it('stores no rounding policy here: the stock block owns the quantity column (I1)', () => {
    // The product is exact; deciding how many decimal places a stored quantity
    // keeps belongs to inventory, which owns that column and its rounding.
    expect(convertQuantity('1.0001', '1.001')).toBe('1.0011001');
  });

  it('refuses to convert a quantity that is not an exact decimal', () => {
    expect(() => convertQuantity('1,5', '12')).toThrow(/cantidad/i);
    expect(() => convertQuantity('1', '0')).toThrow(/factor/i);
  });
});

describe('parsing a catalog decimal (S6, S9)', () => {
  it('returns the plain decimal string of the value', () => {
    expect(parseCatalogDecimal('0012.30', 'quantity')).toBe('12.3');
    expect(parseCatalogDecimal('1e3', 'quantity')).toBe('1000');
  });

  it('names the field in the error instead of leaking the parser text', () => {
    expect(() => parseCatalogDecimal('abc', 'quantity')).toThrow(/cantidad/i);
    // A JavaScript number is refused with the field it belongs to.
    expect(() => parseCatalogDecimal(12, 'factor')).toThrow(/factor/i);
  });

  it('does not confuse a missing unit with a bad number', () => {
    // Two failures, two classes: T2 maps them to different envelope codes.
    expect(() => parseCatalogDecimal('x', 'factor')).not.toThrow(UnknownUnitError);
  });
});
