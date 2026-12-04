import type { Variant } from '../../domain/catalog-types';

/**
 * Driven port: the variants of a stockable product (S30, S31).
 *
 * Every read is scoped by `businessId` from the session (S5). A variant is never
 * deleted: it is deactivated and reactivated, and the unique indexes keep the SKU
 * and the attribute combination taken after the deactivation too.
 *
 * Two rules are decided by the database, so two parallel requests leave exactly
 * one winner and the loser answers 409:
 *
 * - `catalog_variant_business_sku_lower_unique` and the trigger
 *   `catalog_sku_namespace_unique` of migration 0007 share **one SKU namespace**
 *   with the products of the business (S30), so a variant SKU can never equal a
 *   product SKU either;
 * - `catalog_variant_product_attributes_key_unique` makes the combination unique
 *   per product on the canonical key the domain computes.
 *
 * Both raise `23505`; the adapter tells them apart by the constraint name and
 * throws `DuplicateSkuError` or `DuplicateVariantCombinationError`.
 *
 * The write paths take the variant row (`update`) or the product row before it,
 * which is what serialises two edits of the same variant and two creations of the
 * same combination.
 */
export const VARIANT_REPOSITORY = Symbol('VariantRepository');

/** How strong the row lock a path takes on the variant it references is. */
export type VariantLockStrength = 'share' | 'update';

export interface NewVariant {
  readonly businessId: string;
  readonly productId: string;
  /** Already trimmed; unique per business ignoring case, in the product namespace. */
  readonly sku: string;
  readonly name: string;
  /** Trimmed names and values, 1 to 5 attributes. */
  readonly attributes: Readonly<Record<string, string>>;
  /** The canonical lower-cased form the unique index of the product compares. */
  readonly attributesKey: string;
}

export interface VariantEdit {
  readonly id: string;
  readonly businessId: string;
  readonly sku: string;
  readonly name: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly attributesKey: string;
}

export interface VariantActiveChange {
  readonly id: string;
  readonly businessId: string;
  readonly isActive: boolean;
}

/** The variant a barcode names, taken with a lock inside its product (S31). */
export interface VariantReference {
  readonly id: string;
  readonly businessId: string;
  readonly productId: string;
  readonly strength: VariantLockStrength;
}

/** A set of variant rows of the business, locked as one statement (S32). */
export interface VariantRowsReference {
  readonly businessId: string;
  readonly ids: readonly string[];
  readonly strength: VariantLockStrength;
}

export interface VariantRepository {
  /** The variants of one product, ordered by name ignoring case (S30). */
  listForProduct(businessId: string, productId: string): Promise<readonly Variant[]>;
  findInBusiness(id: string, businessId: string): Promise<Variant | undefined>;
  /** The row lock of an edit or a state action, so two edits serialise on it. */
  lockInBusiness(id: string, businessId: string): Promise<Variant | undefined>;
  /**
   * The variant of **that** product, locked for the rest of the unit: a variant
   * of another product is not a variant of this one (S31).
   */
  lockInProduct(input: VariantReference): Promise<Variant | undefined>;
  /**
   * Locks the variant rows of the business with those ids in `id` ascending order
   * and returns the ones that exist (S32, S6).
   *
   * A combo takes the variants its components name `share` after it locked the
   * combo and its component products, so two writers that name the same variants
   * in another order wait in the same order and no cycle forms.
   */
  lockRows(input: VariantRowsReference): Promise<readonly Variant[]>;
  /** How many variants the product has, active or not (S31). */
  countForProduct(businessId: string, productId: string): Promise<number>;
  /**
   * How many variants each of those products has, active or not (S32), in one
   * statement: a product missing from the map has none.
   */
  countByProduct(
    businessId: string,
    productIds: readonly string[],
  ): Promise<ReadonlyMap<string, number>>;
  /**
   * @throws DuplicateSkuError when the business already has that SKU, product or
   * variant, ignoring case.
   * @throws DuplicateVariantCombinationError when the product already has it.
   */
  create(input: NewVariant): Promise<Variant>;
  update(input: VariantEdit): Promise<Variant | undefined>;
  setActive(input: VariantActiveChange): Promise<Variant | undefined>;
}
