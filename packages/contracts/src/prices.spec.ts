import { describe, expect, it } from 'vitest';
import {
  API_V1_BASE_PATH,
  CATALOG_PATHS,
  PRICE_ERROR_CODES,
  PRICE_ERROR_MESSAGES,
  PRICE_VALIDATION_FIELD_BY_MESSAGE,
  PRICE_VALIDATION_MESSAGES,
  catalogPriceListDefaultPath,
  catalogPriceListPath,
  catalogPricePath,
  catalogPriceResolvePath,
  type CreatePriceListRequest,
  type CreatePriceRequest,
  type EndPriceRequest,
  type PriceListSummary,
  type PriceResolutionResponse,
  type PriceSummary,
} from './index.js';

/**
 * Price-list contracts of block C3 (S15, S16, S35-S39).
 *
 * The values here are read by the API and by the panel, exactly like the catalog
 * ones: a wrong cell is a wiring bug in two surfaces at once. The money rule of
 * S6 is checked as a shape too — an amount is an exact decimal **string**, and a
 * `number` does not typecheck in any shape below.
 */

describe('price error codes and messages (S35-S39)', () => {
  it('names every refusal of block C3 with its envelope code', () => {
    expect(PRICE_ERROR_CODES).toEqual({
      duplicatePriceListName: 'CONFLICT',
      defaultPriceListCannotBeDeactivated: 'CONFLICT',
      inactivePriceListCannotBeDefault: 'CONFLICT',
      // S35: the flag the database could not move is retried by the client (409).
      defaultPriceListConflict: 'CONFLICT',
      overlappingPrice: 'CONFLICT',
      pastPriceCannotChange: 'CONFLICT',
      priceStartsInThePast: 'VALIDATION_ERROR',
      priceEndBeforeStart: 'VALIDATION_ERROR',
      priceEndInThePast: 'VALIDATION_ERROR',
      priceUnitNotConvertible: 'VALIDATION_ERROR',
      priceVariantNotAllowed: 'VALIDATION_ERROR',
      priceVariantRequired: 'VALIDATION_ERROR',
      priceVariantForeign: 'VALIDATION_ERROR',
      invalidPriceAmount: 'VALIDATION_ERROR',
      invalidPriceCurrency: 'VALIDATION_ERROR',
      unknownPriceList: 'NOT_FOUND',
      unknownPrice: 'NOT_FOUND',
    });
  });

  it('gives every code a Spanish message of its own', () => {
    expect(Object.keys(PRICE_ERROR_MESSAGES).sort()).toEqual(Object.keys(PRICE_ERROR_CODES).sort());
    const messages = Object.values(PRICE_ERROR_MESSAGES);
    for (const message of messages) {
      expect(message.trim()).not.toBe('');
    }
    // Two failures sharing one message could not be told apart by a person.
    expect(new Set(messages).size).toBe(messages.length);
  });

  it('spells out the refusals S35-S39 name (S35, S36, S37, S39)', () => {
    expect(PRICE_ERROR_MESSAGES.duplicatePriceListName).toMatch(/lista de precios/i);
    expect(PRICE_ERROR_MESSAGES.defaultPriceListCannotBeDeactivated).toMatch(/predeterminada/i);
    // S35: an inactive list is never the default one, and the sentence says why.
    expect(PRICE_ERROR_MESSAGES.inactivePriceListCannotBeDefault).toMatch(/predeterminada/i);
    expect(PRICE_ERROR_MESSAGES.inactivePriceListCannotBeDefault).toMatch(/desactivada/i);
    // S35: a flag the server could not move is a 409 the client retries, not a crash.
    expect(PRICE_ERROR_MESSAGES.defaultPriceListConflict).toMatch(/predeterminada/i);
    expect(PRICE_ERROR_MESSAGES.overlappingPrice).toMatch(/período|periodo/i);
    expect(PRICE_ERROR_MESSAGES.priceStartsInThePast).toMatch(/pasado/i);
    expect(PRICE_ERROR_MESSAGES.pastPriceCannotChange).toMatch(/precio nuevo/i);
    expect(PRICE_ERROR_MESSAGES.priceUnitNotConvertible).toMatch(/unidad base/i);
    expect(PRICE_ERROR_MESSAGES.priceVariantNotAllowed).toMatch(/variantes/i);
    expect(PRICE_ERROR_MESSAGES.priceVariantRequired).toMatch(/producto/i);
    expect(PRICE_ERROR_MESSAGES.priceVariantForeign).toMatch(/variante/i);
    expect(PRICE_ERROR_MESSAGES.unknownPriceList).toMatch(/lista de precios/i);
    expect(PRICE_ERROR_MESSAGES.unknownPrice).toMatch(/precio/i);
    expect(PRICE_ERROR_MESSAGES.invalidPriceCurrency).toMatch(/moneda/i);
    expect(PRICE_ERROR_MESSAGES.invalidPriceAmount).toMatch(/importe/i);
    expect(PRICE_ERROR_MESSAGES.priceEndInThePast).toMatch(/fin/i);
    expect(PRICE_ERROR_MESSAGES.priceEndBeforeStart).toMatch(/inicio/i);
  });

  it('keeps a field validation message for every price input it names', () => {
    for (const [name, message] of Object.entries(PRICE_VALIDATION_MESSAGES)) {
      expect(message.trim(), name).not.toBe('');
      expect(PRICE_VALIDATION_FIELD_BY_MESSAGE[message], name).toBeDefined();
    }
    expect(PRICE_VALIDATION_FIELD_BY_MESSAGE[PRICE_VALIDATION_MESSAGES.priceListNameTooLong]).toBe(
      'name',
    );
    expect(PRICE_VALIDATION_FIELD_BY_MESSAGE[PRICE_VALIDATION_MESSAGES.priceValidFromInvalid]).toBe(
      'validFrom',
    );
    expect(PRICE_VALIDATION_FIELD_BY_MESSAGE[PRICE_VALIDATION_MESSAGES.priceValidToInvalid]).toBe(
      'validTo',
    );
  });
});

describe('price list and price DTOs (S15, S35-S38)', () => {
  it('shows a list with its default and active flags (S35)', () => {
    const list: PriceListSummary = {
      id: 'l1',
      name: 'Minorista',
      isDefault: true,
      isActive: true,
    };
    const request: CreatePriceListRequest = { name: 'Mayorista' };

    expect(list.isDefault).toBe(true);
    expect(request.name).toBe('Mayorista');
  });

  it('carries the amount and the two instants as strings, never numbers (S4, S36)', () => {
    const price: PriceSummary = {
      id: 'pr1',
      priceListId: 'l1',
      productId: 'p1',
      variantId: null,
      unitId: 'u1',
      currency: 'CUP',
      amount: '19.99000000',
      validFrom: '2026-12-03T00:00:00.000Z',
      validTo: null,
    };
    const request: CreatePriceRequest = {
      priceListId: 'l1',
      productId: 'p1',
      variantId: null,
      unitId: 'u1',
      currency: 'CUP',
      amount: '19.99',
      validFrom: '2026-12-03T00:00:00.000Z',
      validTo: null,
    };
    const end: EndPriceRequest = { validTo: '2027-01-01T00:00:00.000Z' };

    expect([
      typeof price.amount,
      typeof price.validFrom,
      typeof request.amount,
      typeof request.validFrom,
      typeof end.validTo,
    ]).toEqual(['string', 'string', 'string', 'string', 'string']);
    expect(price.validTo).toBeNull();
  });

  it('resolves to one price or to nothing (S38)', () => {
    const found: PriceResolutionResponse = {
      price: {
        id: 'pr1',
        priceListId: 'l1',
        productId: 'p1',
        variantId: 'v1',
        unitId: 'u1',
        currency: 'CUP',
        amount: '25.00000000',
        validFrom: '2026-12-01T00:00:00.000Z',
        validTo: null,
      },
    };
    const missing: PriceResolutionResponse = { price: null };

    expect(found.price?.variantId).toBe('v1');
    expect(missing.price).toBeNull();
  });
});

/** The query values of a path, decoded; the package has no `URLSearchParams`. */
function queryOf(path: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const pair of (path.split('?')[1] ?? '').split('&')) {
    const [name, value = ''] = pair.split('=');
    values.set(decodeURIComponent(name ?? ''), decodeURIComponent(value));
  }
  return values;
}

describe('price paths (S35, S36, S38)', () => {
  it('hangs the new endpoints under the catalog prefix', () => {
    for (const path of [
      CATALOG_PATHS.priceLists,
      CATALOG_PATHS.priceList,
      CATALOG_PATHS.priceListDefault,
      CATALOG_PATHS.priceListDeactivate,
      CATALOG_PATHS.priceListReactivate,
      CATALOG_PATHS.prices,
      CATALOG_PATHS.price,
      CATALOG_PATHS.priceEnd,
      CATALOG_PATHS.priceResolve,
    ]) {
      expect(path.startsWith(`${API_V1_BASE_PATH}/catalog/`), path).toBe(true);
    }
  });

  it('builds the path of one list and of one price from the id the list returned', () => {
    expect(catalogPriceListPath('l1')).toBe(`${API_V1_BASE_PATH}/catalog/price-lists/l1`);
    expect(catalogPriceListPath('l1', 'deactivate')).toBe(
      `${API_V1_BASE_PATH}/catalog/price-lists/l1/deactivate`,
    );
    expect(catalogPriceListDefaultPath('l1')).toBe(
      `${API_V1_BASE_PATH}/catalog/price-lists/l1/default`,
    );
    expect(catalogPricePath('pr1')).toBe(`${API_V1_BASE_PATH}/catalog/prices/pr1`);
    expect(catalogPricePath('pr1', 'end')).toBe(`${API_V1_BASE_PATH}/catalog/prices/pr1/end`);
    // Encoded, so a value with a slash cannot name another route.
    expect(catalogPricePath('a/b')).toBe(`${API_V1_BASE_PATH}/catalog/prices/a%2Fb`);
  });

  it('resolves by product, unit, currency and instant (S38)', () => {
    const path = catalogPriceResolvePath({
      productId: 'p1',
      variantId: 'v1',
      unitId: 'u1',
      currency: 'CUP',
      at: '2026-12-03T10:00:00.000Z',
    });

    expect(path.startsWith(`${API_V1_BASE_PATH}/catalog/prices/resolve?`)).toBe(true);
    const query = queryOf(path);
    expect(query.get('productId')).toBe('p1');
    expect(query.get('variantId')).toBe('v1');
    expect(query.get('unitId')).toBe('u1');
    expect(query.get('currency')).toBe('CUP');
    expect(query.get('at')).toBe('2026-12-03T10:00:00.000Z');
    // The default list is left out on purpose: the API picks it when absent.
    expect(query.has('priceListId')).toBe(false);
    expect(
      queryOf(
        catalogPriceResolvePath({
          productId: 'p1',
          unitId: 'u1',
          currency: 'USD',
          at: '2026-12-03T10:00:00.000Z',
          priceListId: 'l2',
        }),
      ).get('priceListId'),
    ).toBe('l2');
  });
});
