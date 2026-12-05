import { describe, expect, it } from 'vitest';
import { CatalogValidationError } from './catalog-errors';
import { DefaultPriceListDeactivationError } from './price-errors';
import { assertPriceListDeactivatable, assertPriceListName } from './price-list';

/**
 * A price list is a name, a default flag and an active state (S15, S35). The two
 * rules here are the ones a request can break: the name, which the unique index
 * of the business compares ignoring case, and the deactivation of the default
 * list, which S35 refuses.
 */

describe('the name of a price list (S35)', () => {
  it('is trimmed, so " Minorista" and "Minorista" are the same name', () => {
    expect(assertPriceListName('  Minorista  ')).toBe('Minorista');
    expect(assertPriceListName('Mayorista')).toBe('Mayorista');
  });

  it('is required and bounded at 80 characters', () => {
    expect(() => assertPriceListName('')).toThrow(CatalogValidationError);
    expect(() => assertPriceListName('   ')).toThrow(CatalogValidationError);
    expect(() => assertPriceListName(undefined)).toThrow(CatalogValidationError);
    expect(assertPriceListName('a'.repeat(80))).toHaveLength(80);
    expect(() => assertPriceListName('a'.repeat(81))).toThrow(CatalogValidationError);
  });

  it('refuses a control character PostgreSQL cannot store', () => {
    expect(() => assertPriceListName('Minor\u0000ista')).toThrow(CatalogValidationError);
  });

  it('names the field the message belongs to', () => {
    try {
      assertPriceListName('');
    } catch (error) {
      expect((error as CatalogValidationError).field).toBe('name');
    }
  });
});

describe('deactivating a price list (S35)', () => {
  it('refuses the default list', () => {
    expect(() => assertPriceListDeactivatable({ isDefault: true, isActive: true })).toThrow(
      DefaultPriceListDeactivationError,
    );
  });

  it('accepts a list that is not the default, active or already inactive', () => {
    expect(() =>
      assertPriceListDeactivatable({ isDefault: false, isActive: true }),
    ).not.toThrow();
    expect(() =>
      assertPriceListDeactivatable({ isDefault: false, isActive: false }),
    ).not.toThrow();
  });
});
