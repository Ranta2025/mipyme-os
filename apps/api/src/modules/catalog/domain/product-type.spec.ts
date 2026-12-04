import { describe, expect, it } from 'vitest';
import { ProductKindTrackingModeError, ProductTypeChangeError } from './catalog-errors';
import { assertProductTypeUnchanged, assertTrackingModeForProductKind } from './product-type';

/**
 * The product kind of block C2 (S14, S29, S32).
 *
 * Two rules are about the kind itself and neither needs a database:
 *
 * 1. the kind is chosen at creation and cannot change afterwards (S14), so a body
 *    that asks for another one is a conflict with the stored row;
 * 2. a service and a combo have no stock, so their tracking mode is always `none`
 *    (S29, S32) — `lot` and `serial` are only meaningful for a stockable product.
 */

describe('the tracking mode of a product kind (S29, S32)', () => {
  it('accepts every tracking mode for a stockable product', () => {
    for (const trackingMode of ['none', 'lot', 'serial'] as const) {
      expect(() => assertTrackingModeForProductKind({ type: 'stockable', trackingMode })).not.toThrow();
    }
  });

  it('refuses a service with a tracking mode other than none', () => {
    expect(() =>
      assertTrackingModeForProductKind({ type: 'service', trackingMode: 'none' }),
    ).not.toThrow();

    for (const trackingMode of ['lot', 'serial'] as const) {
      expect(() =>
        assertTrackingModeForProductKind({ type: 'service', trackingMode }),
      ).toThrow(ProductKindTrackingModeError);
    }
    expect(() =>
      assertTrackingModeForProductKind({ type: 'service', trackingMode: 'lot' }),
    ).toThrow(/servicio/i);
  });

  it('refuses a combo with a tracking mode other than none', () => {
    expect(() =>
      assertTrackingModeForProductKind({ type: 'combo', trackingMode: 'none' }),
    ).not.toThrow();
    expect(() => assertTrackingModeForProductKind({ type: 'combo', trackingMode: 'serial' })).toThrow(
      ProductKindTrackingModeError,
    );
  });
});

describe('the kind of a product never changes (S14)', () => {
  it('accepts the stored kind, and a body that does not mention one', () => {
    for (const type of ['stockable', 'service', 'combo'] as const) {
      expect(() => assertProductTypeUnchanged({ stored: type, requested: type })).not.toThrow();
      expect(() => assertProductTypeUnchanged({ stored: type, requested: undefined })).not.toThrow();
    }
  });

  it('refuses a request that asks for another kind', () => {
    expect(() =>
      assertProductTypeUnchanged({ stored: 'stockable', requested: 'service' }),
    ).toThrow(ProductTypeChangeError);
    expect(() =>
      assertProductTypeUnchanged({ stored: 'service', requested: 'stockable' }),
    ).toThrow(/no se puede cambiar/i);
  });
});
