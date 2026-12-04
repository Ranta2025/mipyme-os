import type { ComboComponent } from '../../domain/catalog-types';

/**
 * Driven port: the component list of a combo (S32, S33).
 *
 * The list is **replaced as a whole**: the table is the one place the application
 * deletes from, because S32 says one request states the whole list and the audit
 * row keeps the old and the new one. Two statements of the same unit, so a
 * rollback leaves the previous list untouched.
 *
 * The rules that need to look at the component product — no nesting, no
 * self-reference, a variant exactly when the product has variants, a decimal
 * quantity only for a product sold by weight — are the domain's
 * (`assertComboComponents`), fed with the facts the use case resolves. This port
 * only stores what the domain accepted, so no rule can live in two places.
 *
 * The read returns each component with what it names: the variant when it names
 * one, the product otherwise. That is what the view shows (S33), and a deactivated
 * component is reported instead of hidden — deactivating a product or a variant
 * never changes a combo.
 */
export const COMBO_REPOSITORY = Symbol('ComboRepository');

/** What one component of the list names, as the view shows it (S33). */
export interface ComboComponentNamed {
  readonly id: string;
  readonly name: string;
  readonly sku: string;
  readonly isActive: boolean;
}

/** One stored component with the product it names and, optionally, its variant. */
export interface ComboComponentView {
  readonly component: ComboComponent;
  /** The component product, always present. */
  readonly product: ComboComponentNamed;
  /** The variant the component names, or `null` when it names the product alone. */
  readonly variant: ComboComponentNamed | null;
}

/** One component of the list to store, already accepted by the domain (S32). */
export interface NewComboComponent {
  readonly productId: string;
  readonly variantId: string | null;
  /** Exact decimal string greater than zero, in the base unit of the product. */
  readonly quantity: string;
  /** Position of the list, from zero: the view keeps the order of the request. */
  readonly position: number;
}

export interface ComboComponentList {
  readonly businessId: string;
  readonly comboProductId: string;
  /** In the order of the request; positions are written from this order. */
  readonly components: readonly NewComboComponent[];
}

export interface ComboRepository {
  /** The list of one combo, in the order the request left it (S32). */
  listForCombo(businessId: string, comboProductId: string): Promise<readonly ComboComponentView[]>;
  /**
   * How many components of the business name that product without a variant
   * (S32, S31).
   *
   * The first variant of a product is refused while this is greater than zero: a
   * stored component would name the product alone while it has variants.
   */
  countWithoutVariantForProduct(businessId: string, productId: string): Promise<number>;
  /**
   * Whether a component of the business names that product with a fractional
   * quantity, taking those rows `update` first (S32).
   *
   * The caller holds the product row `update`, so a product can stop being sold by
   * weight only while no combo needs a decimal quantity of it.
   */
  lockFractionalQuantityForProduct(businessId: string, productId: string): Promise<boolean>;
  /** Deletes the stored list and writes the new one, in the caller's unit (S32). */
  replace(input: ComboComponentList): Promise<void>;
}
