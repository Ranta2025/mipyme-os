import { describe, expect, it } from 'vitest';
import { resolvePrice, type PriceCandidate, type PriceResolutionRequest } from './price-resolution';

/**
 * Resolution of the price of a sale (S38): given a product, an optional variant,
 * a unit, a currency, an instant and a list, the variant price valid at that
 * instant wins over the product-level price, and anything inactive resolves to
 * nothing.
 *
 * The function is pure: it receives the rows the repository already read and the
 * active flags of the three rows they hang from, so the order is decided here and
 * nowhere else. Inventory and POS both call it through the catalog module.
 */

const AT = new Date('2026-12-15T10:00:00.000Z');

function candidate(overrides: Partial<PriceCandidate> = {}): PriceCandidate {
  return {
    id: 'pr-product',
    priceListId: 'l1',
    productId: 'p1',
    variantId: null,
    unitId: 'u1',
    currency: 'CUP',
    amount: '10.00000000',
    validFrom: new Date('2026-12-01T00:00:00.000Z'),
    validTo: null,
    ...overrides,
  };
}

function request(overrides: Partial<PriceResolutionRequest> = {}): PriceResolutionRequest {
  return {
    productId: 'p1',
    variantId: 'v1',
    unitId: 'u1',
    currency: 'CUP',
    at: AT,
    priceListId: 'l1',
    priceListActive: true,
    productActive: true,
    variantActive: true,
    ...overrides,
  };
}

describe('resolution order (S38)', () => {
  it('prefers the variant price over the product-level price', () => {
    const variant = candidate({ id: 'pr-variant', variantId: 'v1', amount: '25.00000000' });
    const product = candidate();

    const resolved = resolvePrice(request(), [product, variant]);

    expect(resolved?.id).toBe('pr-variant');
  });

  it('falls back to the product-level price when the variant has none', () => {
    const otherVariant = candidate({ id: 'pr-other', variantId: 'v2', amount: '30.00000000' });

    const resolved = resolvePrice(request(), [candidate(), otherVariant]);

    expect(resolved?.id).toBe('pr-product');
    expect(resolved?.variantId).toBeNull();
  });

  it('returns nothing when there is no price at all', () => {
    expect(resolvePrice(request(), [])).toBeNull();
    expect(resolvePrice(request(), [candidate({ priceListId: 'l2' })])).toBeNull();
  });

  it('asks for the product-level price when the sale names no variant', () => {
    const variant = candidate({ id: 'pr-variant', variantId: 'v1' });

    expect(resolvePrice(request({ variantId: null }), [variant])).toBeNull();
    expect(resolvePrice(request({ variantId: null }), [candidate()])?.id).toBe('pr-product');
  });
});

describe('the keys of a price (S36)', () => {
  it('only considers the requested list, product, unit and currency', () => {
    const wrong = [
      candidate({ id: 'other-list', priceListId: 'l2' }),
      candidate({ id: 'other-product', productId: 'p2' }),
      candidate({ id: 'other-unit', unitId: 'u2' }),
      candidate({ id: 'other-currency', currency: 'USD' }),
    ];

    expect(resolvePrice(request(), wrong)).toBeNull();
  });

  it('only considers the half-open range of the instant', () => {
    const past = candidate({
      id: 'past',
      validFrom: new Date('2026-11-01T00:00:00.000Z'),
      validTo: new Date('2026-12-01T00:00:00.000Z'),
    });
    const startsLater = candidate({
      id: 'later',
      validFrom: new Date('2026-12-16T00:00:00.000Z'),
    });
    const open = candidate({
      id: 'open',
      validFrom: new Date('2026-12-01T00:00:00.000Z'),
      validTo: null,
    });

    expect(resolvePrice(request(), [past, startsLater, open])?.id).toBe('open');
    // The start belongs to the range and the end does not.
    expect(
      resolvePrice(request({ at: new Date('2026-12-01T00:00:00.000Z') }), [past, open])?.id,
    ).toBe('open');
    expect(
      resolvePrice(request({ at: new Date('2026-12-01T00:00:00.000Z') }), [past]),
    ).toBeNull();
  });
});

describe('inactive rows resolve to nothing (S38)', () => {
  const rows = [candidate(), candidate({ id: 'pr-variant', variantId: 'v1' })];

  it('resolves to nothing when the list is inactive', () => {
    expect(resolvePrice(request({ priceListActive: false }), rows)).toBeNull();
  });

  it('resolves to nothing when the product is inactive', () => {
    expect(resolvePrice(request({ productActive: false }), rows)).toBeNull();
  });

  it('resolves to nothing when the variant is inactive', () => {
    expect(resolvePrice(request({ variantActive: false }), rows)).toBeNull();
  });

  it('resolves the product-level price when the sale names no variant', () => {
    // A variant flag with no variant cannot hide a product-level price.
    expect(resolvePrice(request({ variantId: null, variantActive: false }), rows)?.id).toBe(
      'pr-product',
    );
  });
});
