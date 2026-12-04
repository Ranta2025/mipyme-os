import type { Product, ProductType, TrackingMode, Unit } from '../../domain/catalog-types';
import type { ProductCursor } from '../../domain/product-cursor';

/**
 * Driven port: the products of the session's business (S10).
 *
 * Every read is scoped by `businessId` from the session (S5). A product is never
 * deleted: it is deactivated, and the unique SKU index also keeps the SKU of a
 * deactivated product taken, so a code that already existed cannot be handed to a
 * second product by accident.
 *
 * `list` is a **keyset page** over `(lower(name), id)`: ordered, bounded by the
 * limit the interface caps, and stable while products are created — an offset
 * page would repeat or skip a row after an insertion. The page carries the base
 * unit of each product, which is what every quantity is stored in (S9).
 *
 * `create` and `update` translate the unique violation of
 * `catalog_product_business_sku_lower_unique` into `DuplicateSkuError`, so the
 * database decides the SKU rule and two parallel creations leave one winner.
 */
export const PRODUCT_REPOSITORY = Symbol('ProductRepository');

/** One product with the unit its stock is counted in. */
export interface ProductWithUnit {
  readonly product: Product;
  readonly baseUnit: Unit;
}

export interface ProductPage {
  readonly products: readonly ProductWithUnit[];
  /** `null` when there is nothing more; the last row's key otherwise. */
  readonly nextCursor: ProductCursor | null;
}

export interface ProductListInput {
  readonly limit: number;
  readonly cursor?: ProductCursor;
}

export interface NewProduct {
  readonly businessId: string;
  /** Already trimmed; uniqueness ignores case. */
  readonly sku: string;
  readonly name: string;
  readonly categoryId: string | null;
  readonly baseUnitId: string;
  /** Chosen at creation and immutable afterwards (S14). */
  readonly type: ProductType;
  /**
   * Reserved for I1/I2; absent means `none`. The service passes the mode it
   * guarded with `assertTrackingModeForProductKind`, so a service or a combo can
   * only ever store `none` (S29, S32).
   */
  readonly trackingMode?: TrackingMode;
  readonly soldByWeight: boolean;
}

export interface ProductEdit {
  readonly id: string;
  readonly businessId: string;
  readonly sku: string;
  readonly name: string;
  readonly categoryId: string | null;
  readonly baseUnitId: string;
  readonly soldByWeight: boolean;
}

export interface ProductActiveChange {
  readonly id: string;
  readonly businessId: string;
  readonly isActive: boolean;
}

/**
 * How strong the row lock a write takes on the product it references is (S6).
 *
 * `update` is the lock of a change to the product itself and of the writers that
 * add a row to it (a variant), because the rule they check — how many variants it
 * has — must not move while they decide. `share` is the lock of a writer that only
 * references the product, so the change to the product waits for it and the
 * reference cannot commit against a state that already changed.
 */
export type ProductLockStrength = 'share' | 'update';

export interface ProductRepository {
  list(businessId: string, input: ProductListInput): Promise<ProductPage>;
  findInBusiness(id: string, businessId: string): Promise<ProductWithUnit | undefined>;
  /** The row lock of an edit or a state action, so two edits serialise on it. */
  lockInBusiness(id: string, businessId: string): Promise<ProductWithUnit | undefined>;
  /**
   * Locks the product rows of the business with those ids in `id` ascending order
   * (S6, decisions 0007/0013) and returns the ones that exist.
   *
   * A writer that references a product — a barcode of it, the components of a
   * combo — takes its rows `share` first, and a writer that changes it takes the
   * row `update`. The ascending order keeps two writers from waiting in a cycle,
   * and the shared lock keeps a product from receiving the row another writer
   * already decided on. The lock order of every catalog write is: the actor row
   * (S12), then the product rows, then the unit and variant rows, ascending within
   * each class.
   */
  lockRows(
    businessId: string,
    productIds: readonly string[],
    strength: ProductLockStrength,
  ): Promise<readonly Product[]>;
  /** @throws DuplicateSkuError when the business already has that SKU. */
  create(input: NewProduct): Promise<ProductWithUnit>;
  /** @throws DuplicateSkuError when another product holds that SKU. */
  update(input: ProductEdit): Promise<ProductWithUnit | undefined>;
  setActive(input: ProductActiveChange): Promise<ProductWithUnit | undefined>;
}
