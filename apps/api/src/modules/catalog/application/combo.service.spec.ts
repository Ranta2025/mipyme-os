import { describe, expect, it } from 'vitest';
import {
  CatalogForbiddenError,
  CatalogValidationError,
  ComboComponentsRequiredError,
  ComboComponentsTooManyError,
  ComboNestingError,
  ComboSelfReferenceError,
  ComponentVariantNotAllowedError,
  ComponentVariantRequiredError,
  DuplicateComboComponentError,
  InvalidQuantityError,
  NotAComboProductError,
  UnknownProductError,
  UnknownVariantError,
} from '../domain/catalog-errors';
import { COMBO_SERVICE, ComboService } from './combo.service';
import {
  actorFixture,
  FakeBarcodeRepository,
  FakeCatalogActorRepository,
  FakeCatalogAuditRepository,
  FakeCategoryRepository,
  FakeClock,
  FakeComboRepository,
  FakeProductRepository,
  FakeUnitOfWork,
  FakeUnitRepository,
  FakeVariantRepository,
} from '../testing/catalog-fakes.test-support';

/**
 * The components of a combo (S32, S33).
 *
 * Every rule of S32 is proven here, over the fakes: the bounds of the list, no
 * nesting, no self-reference, a variant exactly when the component product has
 * variants, the variant inside the named product, one (product, variant) pair,
 * a positive quantity that is decimal only for a product sold by weight, and only
 * a `combo` product carrying components.
 *
 * The rest is the replacement semantics: the whole list changes in one unit, one
 * audit row keeps the old and the new list, repeating the stored list writes
 * nothing, and a deactivated component is reported instead of being hidden.
 */
function build() {
  const fixture = actorFixture();
  const store = fixture.store;
  const unitOfWork = new FakeUnitOfWork(store);
  const clock = new FakeClock();
  const actors = new FakeCatalogActorRepository(store);
  const categories = new FakeCategoryRepository(store);
  const units = new FakeUnitRepository(store);
  const products = new FakeProductRepository(store);
  const variants = new FakeVariantRepository(store);
  const barcodes = new FakeBarcodeRepository(store);
  const combos = new FakeComboRepository(store);
  const audit = new FakeCatalogAuditRepository(store);
  const service = new ComboService({
    unitOfWork,
    actors,
    products,
    variants,
    combos,
    audit,
    clock,
  });

  return {
    fixture,
    store,
    unitOfWork,
    clock,
    service,
    categories,
    units,
    products,
    variants,
    barcodes,
    combos,
    session: { userId: fixture.owner.id, businessId: fixture.owner.businessId },
    otherSession: { userId: fixture.otherOwner.id, businessId: fixture.otherOwner.businessId },
  };
}

interface Harness extends ReturnType<typeof build> {
  readonly unidadId: string;
  readonly comboId: string;
  readonly aguaId: string;
  readonly camisaId: string;
  readonly camisaMId: string;
  readonly camisaLId: string;
  readonly gorraId: string;
  readonly gorraRojaId: string;
  readonly corteId: string;
  readonly pesoId: string;
  readonly otroComboId: string;
}

/**
 * A combo, a plain stockable product, a stockable product with two variants, a
 * second product with one variant, a service, a product sold by weight and a
 * second combo: everything S32 talks about.
 */
async function withCatalog(): Promise<Harness> {
  const harness = build();
  const businessId = harness.fixture.businessId;
  const unidad = await harness.units.create({ businessId, name: 'Unidad', symbol: 'u' });
  const create = async (
    sku: string,
    name: string,
    type: 'stockable' | 'service' | 'combo',
    soldByWeight = false,
  ): Promise<string> =>
    (
      await harness.products.create({
        businessId,
        sku,
        name,
        categoryId: null,
        baseUnitId: unidad.id,
        type,
        soldByWeight,
      })
    ).product.id;

  const comboId = await create('COMBO-001', 'Combo desayuno', 'combo');
  const aguaId = await create('AGUA-001', 'Agua', 'stockable');
  const camisaId = await create('CAM-001', 'Camisa', 'stockable');
  const gorraId = await create('GORRA-001', 'Gorra', 'stockable');
  const corteId = await create('SRV-001', 'Corte de pelo', 'service');
  const pesoId = await create('PESO-001', 'Queso', 'stockable', true);
  const otroComboId = await create('COMBO-002', 'Combo merienda', 'combo');

  const camisaM = await harness.variants.create({
    businessId,
    productId: camisaId,
    sku: 'CAM-M',
    name: 'M',
    attributes: { Talla: 'M' },
    attributesKey: '[["talla","m"]]',
  });
  const camisaL = await harness.variants.create({
    businessId,
    productId: camisaId,
    sku: 'CAM-L',
    name: 'L',
    attributes: { Talla: 'L' },
    attributesKey: '[["talla","l"]]',
  });
  const gorraRoja = await harness.variants.create({
    businessId,
    productId: gorraId,
    sku: 'GORRA-ROJA',
    name: 'Roja',
    attributes: { Color: 'Roja' },
    attributesKey: '[["color","roja"]]',
  });

  return {
    ...harness,
    unidadId: unidad.id,
    comboId,
    aguaId,
    camisaId,
    camisaMId: camisaM.id,
    camisaLId: camisaL.id,
    gorraId,
    gorraRojaId: gorraRoja.id,
    corteId,
    pesoId,
    otroComboId,
  };
}

describe('reading the components of a combo (S32, S33)', () => {
  it('answers the empty list of a combo that has none yet', async () => {
    const { service, session, comboId } = await withCatalog();

    await expect(service.get(session, comboId)).resolves.toEqual({
      productId: comboId,
      components: [],
    });
  });

  it('answers each component with the name, the SKU and the active state of what it names', async () => {
    const { service, session, comboId, aguaId, camisaId, camisaMId, pesoId } = await withCatalog();
    await service.replace(session, comboId, {
      components: [
        { productId: aguaId, variantId: null, quantity: '2' },
        { productId: camisaId, variantId: camisaMId, quantity: '1' },
        { productId: pesoId, variantId: null, quantity: '0.5' },
      ],
    });

    const combo = await service.get(session, comboId);
    expect(combo.productId).toBe(comboId);
    expect(combo.components).toEqual([
      {
        productId: aguaId,
        variantId: null,
        quantity: '2',
        name: 'Agua',
        sku: 'AGUA-001',
        isActive: true,
      },
      {
        productId: camisaId,
        variantId: camisaMId,
        quantity: '1',
        name: 'M',
        sku: 'CAM-M',
        isActive: true,
      },
      {
        productId: pesoId,
        variantId: null,
        quantity: '0.5',
        name: 'Queso',
        sku: 'PESO-001',
        isActive: true,
      },
    ]);
  });

  it('answers an unknown product, a foreign product and another business as missing (S33)', async () => {
    const { service, session, otherSession, comboId } = await withCatalog();

    await expect(
      service.get(session, '00000000-0000-4000-8000-000000000000'),
    ).rejects.toBeInstanceOf(UnknownProductError);
    await expect(service.get(otherSession, comboId)).rejects.toBeInstanceOf(UnknownProductError);
  });

  it('refuses the components of a product that is not a combo (S32)', async () => {
    const { service, session, aguaId } = await withCatalog();

    await expect(service.get(session, aguaId)).rejects.toBeInstanceOf(NotAComboProductError);
  });

  it('reports a deactivated component as inactive instead of hiding it (S33)', async () => {
    const { service, session, comboId, aguaId, camisaId, camisaMId, variants, products, fixture } =
      await withCatalog();
    await service.replace(session, comboId, {
      components: [
        { productId: aguaId, variantId: null, quantity: '1' },
        { productId: camisaId, variantId: camisaMId, quantity: '1' },
      ],
    });

    await variants.setActive({ id: camisaMId, businessId: fixture.businessId, isActive: false });
    await products.setActive({ id: aguaId, businessId: fixture.businessId, isActive: false });

    const combo = await service.get(session, comboId);
    expect(combo.components).toMatchObject([
      { productId: aguaId, name: 'Agua', isActive: false },
      { productId: camisaId, variantId: camisaMId, name: 'M', isActive: false },
    ]);
  });

  it('keeps the components when a component product or its variant is edited or deactivated', async () => {
    const { service, session, comboId, aguaId, unidadId, variants, products, fixture } =
      await withCatalog();
    await service.replace(session, comboId, {
      components: [{ productId: aguaId, variantId: null, quantity: '1' }],
    });

    await products.update({
      id: aguaId,
      businessId: fixture.businessId,
      sku: 'AGUA-002',
      name: 'Agua mineral',
      categoryId: null,
      baseUnitId: unidadId,
      soldByWeight: false,
    });
    await products.setActive({ id: aguaId, businessId: fixture.businessId, isActive: false });

    const combo = await service.get(session, comboId);
    expect(combo.components).toEqual([
      {
        productId: aguaId,
        variantId: null,
        quantity: '1',
        name: 'Agua mineral',
        sku: 'AGUA-002',
        isActive: false,
      },
    ]);
    // A read never locks anything: the list of the combo is its own row (S32).
    expect(variants.lockedRows).toEqual([]);
  });
});

describe('replacing the components of a combo (S32)', () => {
  it('replaces the whole list and audits the old and the new one in one unit', async () => {
    const { service, session, store, fixture, comboId, aguaId, corteId, clock } =
      await withCatalog();

    const first = await service.replace(session, comboId, {
      components: [{ productId: aguaId, variantId: null, quantity: '2' }],
    });
    expect(first.components).toHaveLength(1);
    // S32: the first replacement has no previous list to keep.
    expect(store.audit).toEqual([
      {
        businessId: fixture.businessId,
        event: 'combo_components_replaced',
        actorUserId: fixture.owner.id,
        targetKind: 'combo',
        targetId: comboId,
        oldValues: null,
        newValues: {
          components: `[{"productId":"${aguaId}","variantId":null,"quantity":"2"}]`,
        },
        occurredAt: clock.now(),
      },
    ]);

    clock.advance(1_000);
    const second = await service.replace(session, comboId, {
      components: [{ productId: corteId, variantId: null, quantity: '1' }],
    });
    expect(second.components).toMatchObject([{ productId: corteId, name: 'Corte de pelo' }]);
    expect(store.audit).toHaveLength(2);
    expect(store.audit[1]).toMatchObject({
      event: 'combo_components_replaced',
      targetKind: 'combo',
      targetId: comboId,
      oldValues: {
        components: `[{"productId":"${aguaId}","variantId":null,"quantity":"2"}]`,
      },
      newValues: {
        components: `[{"productId":"${corteId}","variantId":null,"quantity":"1"}]`,
      },
    });
  });

  it('writes nothing when the request repeats the stored list', async () => {
    const { service, session, store, comboId, aguaId, camisaId, camisaMId } = await withCatalog();
    const list = {
      components: [
        { productId: aguaId, variantId: null, quantity: '2' },
        { productId: camisaId, variantId: camisaMId, quantity: '1' },
      ],
    };
    await service.replace(session, comboId, list);
    const auditBefore = store.audit.length;
    const rowsBefore = store.comboComponents.map((row) => ({ ...row }));

    // The stored list keeps the padded decimal; the same value is not a change.
    const repeated = await service.replace(session, comboId, {
      components: [
        { productId: aguaId, variantId: null, quantity: '2.0000' },
        { productId: camisaId, variantId: camisaMId, quantity: '1.0' },
      ],
    });

    expect(repeated.components).toHaveLength(2);
    expect(store.audit).toHaveLength(auditBefore);
    expect(store.comboComponents).toEqual(rowsBefore);
  });

  it('rewrites the list when only the order changes', async () => {
    const { service, session, store, comboId, aguaId, camisaId, camisaMId } = await withCatalog();
    await service.replace(session, comboId, {
      components: [
        { productId: aguaId, variantId: null, quantity: '1' },
        { productId: camisaId, variantId: camisaMId, quantity: '1' },
      ],
    });
    const auditBefore = store.audit.length;

    const reordered = await service.replace(session, comboId, {
      components: [
        { productId: camisaId, variantId: camisaMId, quantity: '1' },
        { productId: aguaId, variantId: null, quantity: '1' },
      ],
    });

    expect(reordered.components.map((component) => component.productId)).toEqual([
      camisaId,
      aguaId,
    ]);
    expect(store.audit).toHaveLength(auditBefore + 1);
  });

  it('locks the combo, then the component products and the variants, in id order (S6)', async () => {
    const { service, session, products, variants, fixture, comboId, aguaId, camisaId, camisaMId } =
      await withCatalog();

    await service.replace(session, comboId, {
      components: [
        { productId: camisaId, variantId: camisaMId, quantity: '1' },
        { productId: aguaId, variantId: null, quantity: '1' },
      ],
    });

    // The actor row is locked first by `requireCatalogManager` (see
    // `FakeCatalogActorRepository.locked`), then the combo itself `update`, then
    // its component products `share` in `id` order, then the variant rows `share`
    // (S6, decisions 0007/0013).
    expect(products.lockedRows.map((lock) => lock.strength)).toEqual(['update', 'share']);
    expect(products.lockedRows[1]?.productIds).toEqual([aguaId, camisaId].sort());
    expect(variants.lockedRows).toEqual([
      { businessId: fixture.businessId, ids: [camisaMId], strength: 'share' },
    ]);
  });
});

describe('the rules of the component list (S32)', () => {
  it('needs between one and fifty components', async () => {
    const { service, session, store, comboId, aguaId } = await withCatalog();
    const auditBefore = store.audit.length;

    await expect(service.replace(session, comboId, { components: [] })).rejects.toBeInstanceOf(
      ComboComponentsRequiredError,
    );

    const tooMany = Array.from({ length: 51 }, (_unused, index) => ({
      productId: aguaId,
      variantId: null,
      quantity: String(index + 1),
    }));
    await expect(service.replace(session, comboId, { components: tooMany })).rejects.toBeInstanceOf(
      ComboComponentsTooManyError,
    );
    expect(store.comboComponents).toEqual([]);
    expect(store.audit).toHaveLength(auditBefore);
  });

  it('refuses itself and another combo as a component', async () => {
    const { service, session, store, comboId, otroComboId } = await withCatalog();
    const auditBefore = store.audit.length;

    await expect(
      service.replace(session, comboId, {
        components: [{ productId: comboId, variantId: null, quantity: '1' }],
      }),
    ).rejects.toBeInstanceOf(ComboSelfReferenceError);

    await expect(
      service.replace(session, comboId, {
        components: [{ productId: otroComboId, variantId: null, quantity: '1' }],
      }),
    ).rejects.toBeInstanceOf(ComboNestingError);
    expect(store.comboComponents).toEqual([]);
    expect(store.audit).toHaveLength(auditBefore);
  });

  it('names a variant exactly when the component product has variants', async () => {
    const { service, session, store, comboId, aguaId, camisaId, camisaMId } = await withCatalog();
    const auditBefore = store.audit.length;

    // A product with variants: the component must name one.
    await expect(
      service.replace(session, comboId, {
        components: [{ productId: camisaId, variantId: null, quantity: '1' }],
      }),
    ).rejects.toBeInstanceOf(ComponentVariantRequiredError);

    // A product without variants: the component cannot name one.
    await expect(
      service.replace(session, comboId, {
        components: [{ productId: aguaId, variantId: camisaMId, quantity: '1' }],
      }),
    ).rejects.toBeInstanceOf(ComponentVariantNotAllowedError);
    expect(store.comboComponents).toEqual([]);
    expect(store.audit).toHaveLength(auditBefore);
  });

  it('refuses a variant that is not of the named product, as missing', async () => {
    const { service, session, store, comboId, camisaId, camisaMId, gorraRojaId } =
      await withCatalog();
    const auditBefore = store.audit.length;

    // Camisa has variants, so the component names one of its own.
    const own = (
      await service.replace(session, comboId, {
        components: [{ productId: camisaId, variantId: camisaMId, quantity: '1' }],
      })
    ).components;
    expect(own).toHaveLength(1);

    // A variant of another product of the business is not a variant of this one,
    // so it answers the same `404` as one that never existed.
    await expect(
      service.replace(session, comboId, {
        components: [{ productId: camisaId, variantId: gorraRojaId, quantity: '1' }],
      }),
    ).rejects.toBeInstanceOf(UnknownVariantError);
    await expect(
      service.replace(session, comboId, {
        components: [
          { productId: camisaId, variantId: '00000000-0000-4000-8000-000000000000', quantity: '1' },
        ],
      }),
    ).rejects.toBeInstanceOf(UnknownVariantError);
    expect(store.audit).toHaveLength(auditBefore + 1);
  });

  it('refuses an unknown component product, changing nothing', async () => {
    const { service, session, store, comboId } = await withCatalog();

    await expect(
      service.replace(session, comboId, {
        components: [
          { productId: '00000000-0000-4000-8000-000000000000', variantId: null, quantity: '1' },
        ],
      }),
    ).rejects.toBeInstanceOf(UnknownProductError);
    expect(store.comboComponents).toEqual([]);
    expect(store.audit).toEqual([]);
  });

  it('refuses the same (product, variant) pair twice and accepts two variants of one product', async () => {
    const { service, session, store, comboId, aguaId, camisaId, camisaMId, camisaLId } =
      await withCatalog();

    await expect(
      service.replace(session, comboId, {
        components: [
          { productId: aguaId, variantId: null, quantity: '1' },
          { productId: aguaId, variantId: null, quantity: '2' },
        ],
      }),
    ).rejects.toBeInstanceOf(DuplicateComboComponentError);
    expect(store.comboComponents).toEqual([]);

    const twoVariants = await service.replace(session, comboId, {
      components: [
        { productId: camisaId, variantId: camisaMId, quantity: '1' },
        { productId: camisaId, variantId: camisaLId, quantity: '2' },
      ],
    });
    expect(twoVariants.components.map((component) => component.variantId)).toEqual([
      camisaMId,
      camisaLId,
    ]);
  });

  it('refuses a zero, negative or decimal quantity that the component product cannot have', async () => {
    const { service, session, store, comboId, aguaId, pesoId } = await withCatalog();
    const auditBefore = store.audit.length;

    for (const quantity of ['0', '-1', 'no-es-un-numero']) {
      await expect(
        service.replace(session, comboId, {
          components: [{ productId: aguaId, variantId: null, quantity }],
        }),
        quantity,
      ).rejects.toBeInstanceOf(CatalogValidationError);
    }
    // A decimal quantity needs a product sold by weight (S10, S32).
    await expect(
      service.replace(session, comboId, {
        components: [{ productId: aguaId, variantId: null, quantity: '1.5' }],
      }),
    ).rejects.toBeInstanceOf(InvalidQuantityError);

    // The same decimal is fine on the product sold by weight.
    const weighted = await service.replace(session, comboId, {
      components: [{ productId: pesoId, variantId: null, quantity: '1.5' }],
    });
    expect(weighted.components).toMatchObject([{ quantity: '1.5' }]);
    expect(store.audit).toHaveLength(auditBefore + 1);
  });

  it('refuses the components of a product that is not a combo', async () => {
    const { service, session, store, aguaId } = await withCatalog();

    await expect(
      service.replace(session, aguaId, {
        components: [{ productId: aguaId, variantId: null, quantity: '1' }],
      }),
    ).rejects.toBeInstanceOf(NotAComboProductError);
    expect(store.comboComponents).toEqual([]);
    expect(store.audit).toEqual([]);
  });

  it('asks for manageCatalog to replace the list and for viewCatalog to read it', async () => {
    const { service, session, store, fixture, comboId, aguaId } = await withCatalog();
    fixture.setRole(fixture.owner.id, 'cashier');

    await expect(service.get(session, comboId)).resolves.toMatchObject({ components: [] });
    await expect(
      service.replace(session, comboId, {
        components: [{ productId: aguaId, variantId: null, quantity: '1' }],
      }),
    ).rejects.toBeInstanceOf(CatalogForbiddenError);
    expect(store.comboComponents).toEqual([]);
    expect(store.audit).toEqual([]);
  });

  it('exposes the service under its injection token', () => {
    expect(COMBO_SERVICE).toBeDefined();
  });
});
