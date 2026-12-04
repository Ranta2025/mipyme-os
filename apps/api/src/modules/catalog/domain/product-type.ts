import { ProductKindTrackingModeError, ProductTypeChangeError } from './catalog-errors';
import type { ProductType, TrackingMode } from './catalog-types';

/**
 * The kind of a product (S14, S29, S32).
 *
 * Two rules are about the kind itself and neither needs a database:
 *
 * 1. **the kind is chosen at creation and cannot change afterwards** (S14). A
 *    stockable product that became a combo would leave its stock and its layers
 *    pointing at a product that no longer counts units, so the change is a
 *    conflict with the stored row, not a validation of the body.
 * 2. **a service and a combo have no stock, so their tracking mode is always
 *    `none`** (S29, S32): `lot` and `serial` only mean something for a product
 *    whose units are counted. The check lives here so I1 and I2 cannot create a
 *    service tracked by lot through another path.
 */

/** Refuses a tracking mode that the kind cannot have (S29, S32). */
export function assertTrackingModeForProductKind(options: {
  readonly type: ProductType;
  readonly trackingMode: TrackingMode;
}): void {
  const { type, trackingMode } = options;

  if (type !== 'stockable' && trackingMode !== 'none') {
    throw new ProductKindTrackingModeError();
  }
}

/**
 * Refuses a request that asks for another kind than the stored one (S14).
 *
 * A body that does not mention a kind is fine: the field is chosen at creation,
 * so an edit that ignores it cannot change it.
 */
export function assertProductTypeUnchanged(options: {
  readonly stored: ProductType;
  readonly requested: ProductType | undefined;
}): void {
  const { stored, requested } = options;

  if (requested !== undefined && requested !== stored) {
    throw new ProductTypeChangeError();
  }
}
