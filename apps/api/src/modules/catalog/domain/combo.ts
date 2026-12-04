import {
  ComboComponentsRequiredError,
  ComboComponentsTooManyError,
  ComboNestingError,
  ComboSelfReferenceError,
  ComponentVariantNotAllowedError,
  ComponentVariantRequiredError,
  DuplicateComboComponentError,
  UnknownVariantError,
} from './catalog-errors';
import type { ProductType } from './catalog-types';
import { assertQuantityForProduct } from './quantity';

/**
 * The components of a combo (S32), as a pure function over resolved facts.
 *
 * The use case reads each component product and its variants once and hands the
 * facts here. The rules of S32 are about what those facts say — the kind of the
 * product, whether it has variants, whether it is sold by weight — and not about
 * storage, so they are provable without a database and they cannot be
 * re-implemented differently in the controller and in the repository.
 *
 * The quantity is the quantity of the component in **its own base unit** and a
 * decimal only when that product is sold by weight, which is why the check reuses
 * `assertQuantityForProduct`: the rule belongs to the component product, not to
 * the combo.
 */

/** A combo needs at least this many components (S32). */
export const COMBO_COMPONENTS_MIN = 1;

/** A combo holds at most this many components (S32). */
export const COMBO_COMPONENTS_MAX = 50;

/** What the use case resolved about the product a component names. */
export interface ComboComponentProduct {
  readonly id: string;
  readonly type: ProductType;
  readonly soldByWeight: boolean;
  /** Whether the product has any variant at all: the component must name one. */
  readonly hasVariants: boolean;
}

/** One component of the request, with the facts the use case resolved for it. */
export interface ComboComponentFacts {
  readonly productId: string;
  /** `null` when the component names the product without a variant. */
  readonly variantId: string | null;
  /** The quantity as the request sent it; validated here, never before. */
  readonly quantity: unknown;
  readonly product: ComboComponentProduct;
  /** The variant of that product, or `undefined` when it does not exist there. */
  readonly variant?: { readonly id: string } | undefined;
}

/** One accepted component, with the quantity in its exact form. */
export interface ResolvedComboComponent {
  readonly productId: string;
  readonly variantId: string | null;
  /** Exact decimal string greater than zero (S6, S32). */
  readonly quantity: string;
}

/**
 * The component list as the audit trail keeps it (S32, S33).
 *
 * An audit value is a string or a boolean, never an object, so the list travels as
 * its JSON text: one field named `components`, the same shape in the old and in the
 * new state, which is what makes the two comparable by eye in the trail. The
 * quantity stays the exact decimal string, never a `number` (S6).
 */
export function comboComponentsText(
  components: readonly {
    readonly productId: string;
    readonly variantId: string | null;
    readonly quantity: string;
  }[],
): string {
  return JSON.stringify(
    components.map((component) => ({
      productId: component.productId,
      variantId: component.variantId,
      quantity: component.quantity,
    })),
  );
}

/**
 * Validates the component list of a combo and returns it normalised (S32).
 *
 * The rules, in the order they are checked:
 *
 * 1. between 1 and 50 components;
 * 2. a component cannot be the combo itself nor another combo (no nesting);
 * 3. a component product with variants must name one, and a product without
 *    variants cannot name one;
 * 4. the named variant has to exist in that product;
 * 5. the quantity is positive, keeps at most 4 decimals and is decimal only for a
 *    component sold by weight;
 * 6. a (product, variant) pair appears once.
 *
 * @throws a typed catalog error of the contract for every rule, so the interface
 * only has to pick the envelope code.
 */
export function assertComboComponents(options: {
  readonly comboProductId: string;
  readonly components: readonly ComboComponentFacts[];
}): readonly ResolvedComboComponent[] {
  const { comboProductId, components } = options;

  if (components.length < COMBO_COMPONENTS_MIN) {
    throw new ComboComponentsRequiredError();
  }
  if (components.length > COMBO_COMPONENTS_MAX) {
    throw new ComboComponentsTooManyError();
  }

  const resolved: ResolvedComboComponent[] = [];
  const seen = new Set<string>();

  for (const component of components) {
    const { product, productId, variantId } = component;

    if (productId === comboProductId) {
      throw new ComboSelfReferenceError();
    }
    if (product.type === 'combo') {
      throw new ComboNestingError();
    }
    if (product.hasVariants && variantId === null) {
      throw new ComponentVariantRequiredError();
    }
    if (!product.hasVariants && variantId !== null) {
      throw new ComponentVariantNotAllowedError();
    }
    if (variantId !== null && component.variant === undefined) {
      throw new UnknownVariantError();
    }

    const quantity = assertQuantityForProduct(component.quantity, product);
    // `variantId` is part of the key on purpose: the same product with two
    // variants is two components, and the same pair twice is not.
    const key = `${productId}:${variantId ?? ''}`;
    if (seen.has(key)) {
      throw new DuplicateComboComponentError();
    }
    seen.add(key);

    resolved.push({ productId, variantId, quantity });
  }

  return resolved;
}
