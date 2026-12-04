import { describe, expect, it } from 'vitest';
import {
  ComboComponentsTooManyError,
  ComboNestingError,
  ComboSelfReferenceError,
  ComboComponentsRequiredError,
  ComponentVariantNotAllowedError,
  ComponentVariantRequiredError,
  DuplicateComboComponentError,
  InvalidQuantityError,
  UnknownVariantError,
} from './catalog-errors';
import {
  COMBO_COMPONENTS_MAX,
  COMBO_COMPONENTS_MIN,
  assertComboComponents,
  type ComboComponentFacts,
} from './combo';
import type { ProductType } from './catalog-types';

/**
 * The components of a combo (S32), as a pure function over resolved facts.
 *
 * The API reads each component product and its variants once and hands the facts
 * here: the rules of S32 are about what those facts say (a kind, whether the
 * product has variants, whether it is sold by weight), not about storage. That is
 * what makes them provable without a database, and what keeps the same rules from
 * being re-implemented in the controller and in the repository.
 */

/** One component of the list, with the product facts the use case resolves. */
function component(options: {
  readonly productId: string;
  readonly variantId?: string | null;
  readonly quantity?: unknown;
  readonly type?: ProductType;
  readonly soldByWeight?: boolean;
  readonly hasVariants?: boolean;
  readonly variantExists?: boolean;
}): ComboComponentFacts {
  const hasVariants = options.hasVariants ?? false;
  const variantId = options.variantId ?? null;

  return {
    productId: options.productId,
    variantId,
    quantity: options.quantity ?? '1',
    product: {
      id: options.productId,
      type: options.type ?? 'stockable',
      soldByWeight: options.soldByWeight ?? false,
      hasVariants,
    },
    variant:
      variantId !== null && (options.variantExists ?? true) ? { id: variantId } : undefined,
  };
}

describe('the list of components (S32)', () => {
  it('needs at least one component', () => {
    expect(COMBO_COMPONENTS_MIN).toBe(1);
    expect(() => assertComboComponents({ comboProductId: 'c1', components: [] })).toThrow(
      ComboComponentsRequiredError,
    );
  });

  it('holds at most 50 components', () => {
    expect(COMBO_COMPONENTS_MAX).toBe(50);
    const fifty = Array.from({ length: 50 }, (_, index) => component({ productId: `p${index}` }));
    expect(
      assertComboComponents({ comboProductId: 'c1', components: fifty }),
    ).toHaveLength(50);

    const tooMany = Array.from({ length: 51 }, (_, index) => component({ productId: `p${index}` }));
    expect(() => assertComboComponents({ comboProductId: 'c1', components: tooMany })).toThrow(
      ComboComponentsTooManyError,
    );
    expect(() => assertComboComponents({ comboProductId: 'c1', components: tooMany })).toThrow(
      /50/,
    );
  });

  it('returns the components it accepted, with the quantity in its exact form', () => {
    const resolved = assertComboComponents({
      comboProductId: 'c1',
      components: [
        component({ productId: 'p1', quantity: '2.0000' }),
        component({ productId: 'p2', quantity: '1.5', soldByWeight: true }),
      ],
    });

    // Quantities stay strings, never `number` (S6).
    expect(resolved).toEqual([
      { productId: 'p1', variantId: null, quantity: '2' },
      { productId: 'p2', variantId: null, quantity: '1.5' },
    ]);
  });
});

describe('what a component may name (S32)', () => {
  it('cannot be the combo itself', () => {
    expect(() =>
      assertComboComponents({
        comboProductId: 'c1',
        components: [component({ productId: 'c1' })],
      }),
    ).toThrow(ComboSelfReferenceError);
    expect(() =>
      assertComboComponents({
        comboProductId: 'c1',
        components: [component({ productId: 'c1' })],
      }),
    ).toThrow(/sí mismo/i);
  });

  it('cannot be another combo: there is no nesting', () => {
    expect(() =>
      assertComboComponents({
        comboProductId: 'c1',
        components: [component({ productId: 'c2', type: 'combo' })],
      }),
    ).toThrow(ComboNestingError);
    expect(() =>
      assertComboComponents({
        comboProductId: 'c1',
        components: [component({ productId: 'c2', type: 'combo' })],
      }),
    ).toThrow(/combo/i);
  });

  it('accepts a service as a component, because a service has no stock either (S29)', () => {
    const resolved = assertComboComponents({
      comboProductId: 'c1',
      components: [component({ productId: 's1', type: 'service' })],
    });

    expect(resolved).toHaveLength(1);
  });

  it('must name a variant when the component product has variants', () => {
    const withVariants = component({ productId: 'p1', hasVariants: true, variantId: null });
    expect(() =>
      assertComboComponents({ comboProductId: 'c1', components: [withVariants] }),
    ).toThrow(ComponentVariantRequiredError);
    expect(() =>
      assertComboComponents({ comboProductId: 'c1', components: [withVariants] }),
    ).toThrow(/variante/i);
  });

  it('cannot name a variant when the component product has none', () => {
    const withoutVariants = component({ productId: 'p1', variantId: 'v1' });
    expect(() =>
      assertComboComponents({ comboProductId: 'c1', components: [withoutVariants] }),
    ).toThrow(ComponentVariantNotAllowedError);
    expect(() =>
      assertComboComponents({ comboProductId: 'c1', components: [withoutVariants] }),
    ).toThrow(/variante/i);
  });

  it('must name a variant that exists in that product', () => {
    const unknown = component({
      productId: 'p1',
      hasVariants: true,
      variantId: 'v9',
      variantExists: false,
    });

    expect(() =>
      assertComboComponents({ comboProductId: 'c1', components: [unknown] }),
    ).toThrow(UnknownVariantError);
  });

  it('appears once per product and variant pair', () => {
    // The same variant twice is refused whatever the quantity says (S32).
    expect(() =>
      assertComboComponents({
        comboProductId: 'c1',
        components: [
          component({ productId: 'p1', hasVariants: true, variantId: 'v1' }),
          component({
            productId: 'p1',
            hasVariants: true,
            variantId: 'v1',
            quantity: '3',
          }),
        ],
      }),
    ).toThrow(DuplicateComboComponentError);

    // The same product with two different variants is two components.
    const resolved = assertComboComponents({
      comboProductId: 'c1',
      components: [
        component({ productId: 'p1', hasVariants: true, variantId: 'v1' }),
        component({ productId: 'p1', hasVariants: true, variantId: 'v2' }),
        component({ productId: 'p2' }),
      ],
    });
    expect(resolved).toHaveLength(3);
  });
});

describe('the quantity of a component (S32)', () => {
  it('is positive and keeps at most 4 decimal places', () => {
    for (const invalid of ['0', '-1', '1.23456', 'uno']) {
      expect(
        () =>
          assertComboComponents({
            comboProductId: 'c1',
            components: [component({ productId: 'p1', quantity: invalid })],
          }),
        invalid,
      ).toThrow(/cantidad/i);
    }
  });

  it('is decimal only when the component is sold by weight', () => {
    // The rule belongs to the component product, which the use case resolved.
    expect(() =>
      assertComboComponents({
        comboProductId: 'c1',
        components: [component({ productId: 'p1', quantity: '1.5' })],
      }),
    ).toThrow(InvalidQuantityError);

    expect(
      assertComboComponents({
        comboProductId: 'c1',
        components: [component({ productId: 'p1', quantity: '1.5', soldByWeight: true })],
      }),
    ).toEqual([{ productId: 'p1', variantId: null, quantity: '1.5' }]);
  });
});
