import { describe, expect, it } from 'vitest';
import { CATALOG_AUDIT_EVENTS, CATALOG_PRODUCT_TYPES, CATALOG_TRACKING_MODES } from '@mipyme-os/contracts';
import {
  CATALOG_PRODUCT_TYPES as DOMAIN_PRODUCT_TYPES,
  CATALOG_TRACKING_MODES as DOMAIN_TRACKING_MODES,
  isCatalogAuditEvent,
  isCatalogAuditTargetKind,
  isCatalogProductType,
  isCatalogTrackingMode,
} from './catalog-types';

/**
 * S10, S12 and S14: the closed sets of the catalog are the ones of the contract,
 * so a database check, a guard and a screen cannot disagree about what exists.
 * The domain re-exports them instead of writing a second list.
 */

describe('closed sets of the catalog (S10, S12, S14)', () => {
  it('keeps one product type and one tracking-mode list, shared with the contract', () => {
    expect([...DOMAIN_PRODUCT_TYPES]).toEqual([...CATALOG_PRODUCT_TYPES]);
    expect([...DOMAIN_TRACKING_MODES]).toEqual([...CATALOG_TRACKING_MODES]);
  });

  it('recognises only the values of the closed sets', () => {
    expect(isCatalogProductType('stockable')).toBe(true);
    // S14: the service and the combo join the closed set, and the column check is
    // rewritten by migration 0007 to accept exactly these three.
    expect(isCatalogProductType('service')).toBe(true);
    expect(isCatalogProductType('combo')).toBe(true);
    for (const unknown of ['variant', 'bundle', '']) {
      expect(isCatalogProductType(unknown), unknown).toBe(false);
    }

    expect(isCatalogTrackingMode('none')).toBe(true);
    expect(isCatalogTrackingMode('lot')).toBe(true);
    expect(isCatalogTrackingMode('serial')).toBe(true);
    expect(isCatalogTrackingMode('barcode')).toBe(false);

    expect(isCatalogAuditEvent('product_created')).toBe(true);
    expect(isCatalogAuditEvent('product_deleted')).toBe(false);
    expect(CATALOG_AUDIT_EVENTS.includes('barcode_deactivated')).toBe(true);
  });

  it('knows the audit events and target kinds of block C2 (S33)', () => {
    // S33 adds five events and two target kinds; the migration's checks are built
    // from these same lists.
    for (const event of [
      'variant_created',
      'variant_updated',
      'variant_deactivated',
      'variant_reactivated',
      'combo_components_replaced',
    ]) {
      expect(isCatalogAuditEvent(event), event).toBe(true);
    }
    expect(isCatalogAuditTargetKind('variant')).toBe(true);
    expect(isCatalogAuditTargetKind('combo')).toBe(true);
    expect(isCatalogAuditTargetKind('service')).toBe(false);
  });
});
