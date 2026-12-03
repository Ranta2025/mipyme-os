import {
  CATALOG_PRODUCT_TYPES,
  CATALOG_TRACKING_MODES,
  CATALOG_AUDIT_EVENTS,
  CATALOG_AUDIT_TARGET_KINDS,
  type CatalogAuditEvent,
  type CatalogAuditTargetKind,
  type CatalogAuditValue,
  type CatalogProductType,
  type CatalogTrackingMode,
} from '@mipyme-os/contracts';

/**
 * Plain types of the catalog (S8-S11) and the closed sets the database also
 * enforces.
 *
 * The domain owns the shape of a stored row; the DTOs of `packages/contracts`
 * own what travels over HTTP. Keeping them apart is what lets the tree, the
 * conversions and the product form change independently, and it is why this file
 * imports nothing but the contract's closed sets — no framework, no ORM, no
 * driver (`.dependency-cruiser.cjs`).
 *
 * Every entity carries `businessId`: the row belongs to exactly one business and
 * the use cases never take that id from a request (S5).
 */

/** Product kinds of the catalog (S10). Shared with the contract and the column check. */
export { CATALOG_PRODUCT_TYPES, CATALOG_TRACKING_MODES };

/** Tracking modes of a product (S10); set by I1/I2, `none` until then. */
export type ProductType = CatalogProductType;
export type TrackingMode = CatalogTrackingMode;

/** One node of the category tree (S8). */
export interface Category {
  readonly id: string;
  readonly businessId: string;
  /** Trimmed; unique among its siblings ignoring case. */
  readonly name: string;
  /** `null` for a root category. */
  readonly parentId: string | null;
  /** A deactivated category keeps its products and its children. */
  readonly isActive: boolean;
}

/** One unit of the business (S9). */
export interface Unit {
  readonly id: string;
  readonly businessId: string;
  /** Trimmed; unique per business ignoring case. */
  readonly name: string;
  /** Trimmed; unique per business ignoring case. */
  readonly symbol: string;
  readonly isActive: boolean;
}

/**
 * How many `toUnit` one `fromUnit` holds (S9). The factor is an exact decimal
 * string, greater than zero; it never becomes a `number`.
 */
export interface UnitConversion {
  readonly id: string;
  readonly businessId: string;
  readonly fromUnitId: string;
  readonly toUnitId: string;
  readonly factor: string;
}

/** One product of the business (S10). */
export interface Product {
  readonly id: string;
  readonly businessId: string;
  /** Trimmed; unique per business ignoring case. */
  readonly sku: string;
  readonly name: string;
  readonly categoryId: string | null;
  /** Stock of this product is counted in this unit (S9). */
  readonly baseUnitId: string;
  readonly type: ProductType;
  readonly trackingMode: TrackingMode;
  /** Only a product sold by weight accepts a decimal quantity (S10). */
  readonly soldByWeight: boolean;
  readonly isActive: boolean;
}

/** One barcode of a product (S11). */
export interface Barcode {
  readonly id: string;
  readonly businessId: string;
  /** Unique per business, compared exactly (S11). */
  readonly code: string;
  readonly productId: string;
  /** The unit the code stands for; `null` means the base unit of the product. */
  readonly unitId: string | null;
  readonly isActive: boolean;
}

/**
 * The old or new state an audit row keeps (S12): the fields that changed. A
 * decimal stays a string, so a quantity or a factor cannot lose digits.
 */
export type AuditValues = Readonly<Record<string, CatalogAuditValue>>;

/** One row of the catalog audit trail (S12). */
export interface CatalogAuditRecord {
  readonly id: string;
  readonly businessId: string;
  readonly event: CatalogAuditEvent;
  readonly actorUserId: string;
  readonly targetKind: CatalogAuditTargetKind;
  readonly targetId: string;
  readonly oldValues: AuditValues | null;
  readonly newValues: AuditValues | null;
  /** Instant of the event. */
  readonly occurredAt: Date;
}

/** Whether `value` is a product kind this block knows (S10, S14 extends it). */
export function isCatalogProductType(value: string): value is ProductType {
  return (CATALOG_PRODUCT_TYPES as readonly string[]).includes(value);
}

/** Whether `value` is one of the reserved tracking modes (S10). */
export function isCatalogTrackingMode(value: string): value is TrackingMode {
  return (CATALOG_TRACKING_MODES as readonly string[]).includes(value);
}

/** Whether `value` is an audit event of the closed set (S12). */
export function isCatalogAuditEvent(value: string): value is CatalogAuditEvent {
  return (CATALOG_AUDIT_EVENTS as readonly string[]).includes(value);
}

/** Whether `value` is a target kind of a catalog audit row (S12). */
export function isCatalogAuditTargetKind(value: string): value is CatalogAuditTargetKind {
  return (CATALOG_AUDIT_TARGET_KINDS as readonly string[]).includes(value);
}
