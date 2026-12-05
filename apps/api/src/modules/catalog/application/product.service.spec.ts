import { CATALOG_ERROR_MESSAGES } from '@mipyme-os/contracts';
import { describe, expect, it } from 'vitest';
import {
  CatalogForbiddenError,
  DuplicateSkuError,
  ProductHasStockError,
  ProductKindTrackingModeError,
  ProductTypeChangeError,
  UnknownCategoryError,
  UnknownProductError,
  UnknownUnitError,
} from '../domain/catalog-errors';
import { decodeProductCursor } from '../domain/product-cursor';
import { PRODUCT_SERVICE, ProductService } from './product.service';
import {
  actorFixture,
  FakeBarcodeRepository,
  FakeCatalogActorRepository,
  FakeCatalogAuditRepository,
  FakeCategoryRepository,
  FakeClock,
  FakeComboRepository,
  FakeProductRepository,
  FakeProductStockUsage,
  FakeUnitOfWork,
  FakeUnitRepository,
} from '../testing/catalog-fakes.test-support';

/**
 * Products (S10): the SKU unique ignoring case, the unit the stock is counted in,
 * the bounded page, the state actions and the audit row of each change.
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
  const barcodes = new FakeBarcodeRepository(store);
  const combos = new FakeComboRepository(store);
  const audit = new FakeCatalogAuditRepository(store);
  const stockUsage = new FakeProductStockUsage();
  const service = new ProductService({
    unitOfWork,
    actors,
    products,
    categories,
    units,
    combos,
    stockUsage,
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
    barcodes,
    combos,
    stockUsage,
    session: { userId: fixture.owner.id, businessId: fixture.owner.businessId },
    otherSession: { userId: fixture.otherOwner.id, businessId: fixture.otherOwner.businessId },
  };
}

/** One unit and one box in the first business, which is what a product needs. */
async function withUnits() {
  const harness = build();
  const unidad = await harness.units.create({
    businessId: harness.fixture.businessId,
    name: 'Unidad',
    symbol: 'u',
  });
  const caja = await harness.units.create({
    businessId: harness.fixture.businessId,
    name: 'Caja',
    symbol: 'cj',
  });
  return { ...harness, unidad, caja };
}

describe('creating a product (S10)', () => {
  it('stores the product and audits its new state', async () => {
    const { service, session, store, fixture, unidad, categories, clock } = await withUnits();
    const categoria = await categories.create({
      businessId: fixture.businessId,
      name: 'Bebidas',
      parentId: null,
    });

    const created = await service.create(session, {
      sku: 'REF-001',
      name: 'Café molido',
      categoryId: categoria.id,
      baseUnitId: unidad.id,
      type: 'stockable',
      soldByWeight: true,
    });

    expect(created).toMatchObject({
      sku: 'REF-001',
      name: 'Café molido',
      categoryId: categoria.id,
      baseUnitId: unidad.id,
      type: 'stockable',
      trackingMode: 'none',
      soldByWeight: true,
      isActive: true,
      baseUnit: { id: unidad.id, name: 'Unidad', symbol: 'u' },
    });
    expect(store.audit).toContainEqual({
      businessId: fixture.businessId,
      event: 'product_created',
      actorUserId: fixture.owner.id,
      targetKind: 'product',
      targetId: created.id,
      oldValues: null,
      newValues: {
        sku: 'REF-001',
        name: 'Café molido',
        categoryId: categoria.id,
        baseUnitId: unidad.id,
        type: 'stockable',
        trackingMode: 'none',
        soldByWeight: true,
      },
      occurredAt: clock.now(),
    });
  });

  it('creates a service and a combo, which are always tracked as none (S14, S29)', async () => {
    const { service, session, unidad } = await withUnits();

    for (const type of ['service', 'combo'] as const) {
      await expect(
        service.create(session, {
          sku: `REF-${type}`,
          name: `Producto ${type}`,
          categoryId: null,
          baseUnitId: unidad.id,
          type,
          soldByWeight: false,
        }),
      ).resolves.toMatchObject({ type, trackingMode: 'none' });
    }
  });

  it('refuses a service with a tracking mode other than none, writing nothing (S29)', async () => {
    const { service, session, store, unidad } = await withUnits();
    const auditBefore = store.audit.length;

    await expect(
      service.create(session, {
        sku: 'REF-SRV',
        name: 'Corte de pelo',
        categoryId: null,
        baseUnitId: unidad.id,
        type: 'service',
        trackingMode: 'lot',
        soldByWeight: false,
      }),
    ).rejects.toBeInstanceOf(ProductKindTrackingModeError);
    expect(store.products).toEqual([]);
    expect(store.audit).toHaveLength(auditBefore);

    // The guard is wired and open for the future field: a stockable product may
    // still be tracked by lot, which is what I1 will use.
    await expect(
      service.create(session, {
        sku: 'REF-LOT',
        name: 'Arroz',
        categoryId: null,
        baseUnitId: unidad.id,
        type: 'stockable',
        trackingMode: 'lot',
        soldByWeight: false,
      }),
    ).resolves.toMatchObject({ type: 'stockable', trackingMode: 'lot' });
  });

  it('answers a missing or foreign category as a 404, writing nothing', async () => {
    const { service, session, otherSession, store, unidad, categories } = await withUnits();
    const foreign = await categories.create({
      businessId: otherSession.businessId,
      name: 'Bebidas',
      parentId: null,
    });

    await expect(
      service.create(session, {
        sku: 'REF-1',
        name: 'Arroz',
        categoryId: foreign.id,
        baseUnitId: unidad.id,
        type: 'stockable',
        soldByWeight: false,
      }),
    ).rejects.toBeInstanceOf(UnknownCategoryError);
    await expect(
      service.create(session, {
        sku: 'REF-2',
        name: 'Arroz',
        categoryId: '00000000-0000-4000-8000-000000000000',
        baseUnitId: unidad.id,
        type: 'stockable',
        soldByWeight: false,
      }),
    ).rejects.toBeInstanceOf(UnknownCategoryError);

    expect(store.products).toEqual([]);
  });

  it('refuses a base unit of another business as missing', async () => {
    const { service, session, otherSession, store, units } = build();
    const foreignUnit = await units.create({
      businessId: otherSession.businessId,
      name: 'Caja',
      symbol: 'cj',
    });

    await expect(
      service.create(session, {
        sku: 'REF-1',
        name: 'Arroz',
        categoryId: null,
        baseUnitId: foreignUnit.id,
        type: 'stockable',
        soldByWeight: false,
      }),
    ).rejects.toBeInstanceOf(UnknownUnitError);
    expect(store.products).toEqual([]);
  });

  it('refuses a SKU another product already holds, ignoring case', async () => {
    const { service, session, store, unidad } = await withUnits();
    await service.create(session, {
      sku: 'REF-001',
      name: 'Café molido',
      categoryId: null,
      baseUnitId: unidad.id,
      type: 'stockable',
      soldByWeight: false,
    });

    await expect(
      service.create(session, {
        sku: 'ref-001',
        name: 'Otro café',
        categoryId: null,
        baseUnitId: unidad.id,
        type: 'stockable',
        soldByWeight: false,
      }),
    ).rejects.toBeInstanceOf(DuplicateSkuError);
    expect(store.products).toHaveLength(1);
  });
});

describe('listing products (S10)', () => {
  it('orders by name ignoring case and pages with a keyset cursor', async () => {
    const { service, session, unidad } = await withUnits();
    for (const [sku, name] of [
      ['REF-3', 'Café'],
      ['REF-1', 'arroz'],
      ['REF-2', 'Banano'],
    ] as const) {
      await service.create(session, {
        sku,
        name,
        categoryId: null,
        baseUnitId: unidad.id,
        type: 'stockable',
        soldByWeight: false,
      });
    }

    const first = await service.list(session, { limit: 2 });
    expect(first.products.map((product) => product.name)).toEqual(['arroz', 'Banano']);
    expect(first.nextCursor).not.toBeNull();

    const second = await service.list(session, {
      limit: 2,
      cursor: decodeProductCursor(first.nextCursor ?? ''),
    });
    expect(second.products.map((product) => product.name)).toEqual(['Café']);
    expect(second.nextCursor).toBeNull();

    const all = await service.list(session, { limit: 50 });
    expect(all.products.map((product) => product.name)).toEqual(['arroz', 'Banano', 'Café']);
  });

  it('never lists or reads a product of another business', async () => {
    const { service, session, otherSession, units, products, store, fixture } = build();
    const foreignUnit = await units.create({
      businessId: otherSession.businessId,
      name: 'Caja',
      symbol: 'cj',
    });
    const foreign = await products.create({
      businessId: otherSession.businessId,
      sku: 'REF-9',
      name: 'Ajeno',
      categoryId: null,
      baseUnitId: foreignUnit.id,
      type: 'stockable',
      soldByWeight: false,
    });

    await expect(service.list(session, { limit: 10 })).resolves.toMatchObject({ products: [] });
    await expect(service.get(session, foreign.product.id)).rejects.toBeInstanceOf(
      UnknownProductError,
    );
    expect(store.products).toHaveLength(1);
    expect(fixture.businessId).not.toBe(fixture.otherBusinessId);
  });
});

describe('editing a product (S10)', () => {
  it('audits only the fields that changed, and nothing when nothing changes', async () => {
    const { service, session, store, unidad, caja } = await withUnits();
    const created = await service.create(session, {
      sku: 'REF-001',
      name: 'Café molido',
      categoryId: null,
      baseUnitId: unidad.id,
      type: 'stockable',
      soldByWeight: false,
    });

    const updated = await service.update(session, created.id, {
      sku: 'REF-001',
      name: 'Café molido premium',
      categoryId: null,
      baseUnitId: caja.id,
      soldByWeight: true,
    });

    expect(updated).toMatchObject({ name: 'Café molido premium', baseUnitId: caja.id });
    expect(store.audit.at(-1)).toMatchObject({
      event: 'product_updated',
      targetId: created.id,
      oldValues: { name: 'Café molido', baseUnitId: unidad.id, soldByWeight: false },
      newValues: { name: 'Café molido premium', baseUnitId: caja.id, soldByWeight: true },
    });

    const auditBefore = store.audit.length;
    await service.update(session, created.id, {
      sku: 'REF-001',
      name: 'Café molido premium',
      categoryId: null,
      baseUnitId: caja.id,
      soldByWeight: true,
    });
    expect(store.audit).toHaveLength(auditBefore);
  });

  it('refuses to stop selling by weight while a combo holds a fractional quantity (S32)', async () => {
    const { service, session, store, fixture, unidad, combos } = await withUnits();
    const queso = await service.create(session, {
      sku: 'QUESO-001',
      name: 'Queso',
      categoryId: null,
      baseUnitId: unidad.id,
      type: 'stockable',
      soldByWeight: true,
    });
    const combo = await service.create(session, {
      sku: 'COMBO-001',
      name: 'Combo merienda',
      categoryId: null,
      baseUnitId: unidad.id,
      type: 'combo',
      soldByWeight: false,
    });
    await combos.replace({
      businessId: fixture.businessId,
      comboProductId: combo.id,
      components: [{ productId: queso.id, variantId: null, quantity: '1.5', position: 0 }],
    });
    const auditBefore = store.audit.length;

    await expect(
      service.update(session, queso.id, {
        sku: 'QUESO-001',
        name: 'Queso',
        categoryId: null,
        baseUnitId: unidad.id,
        soldByWeight: false,
      }),
    ).rejects.toMatchObject({
      message: CATALOG_ERROR_MESSAGES.fractionalComboQuantity,
    });
    expect(store.products.find((row) => row.id === queso.id)?.soldByWeight).toBe(true);
    expect(store.audit).toHaveLength(auditBefore);

    // A whole quantity needs no decimal, so the product may stop being sold by weight.
    await combos.replace({
      businessId: fixture.businessId,
      comboProductId: combo.id,
      components: [{ productId: queso.id, variantId: null, quantity: '2', position: 0 }],
    });
    await expect(
      service.update(session, queso.id, {
        sku: 'QUESO-001',
        name: 'Queso',
        categoryId: null,
        baseUnitId: unidad.id,
        soldByWeight: false,
      }),
    ).resolves.toMatchObject({ soldByWeight: false });
  });

  it('refuses a product that already holds stock from changing its base unit (S23)', async () => {
    const { service, session, store, fixture, unidad, caja, stockUsage } = await withUnits();
    const producto = await service.create(session, {
      sku: 'REF-001',
      name: 'Café molido',
      categoryId: null,
      baseUnitId: unidad.id,
      type: 'stockable',
      soldByWeight: false,
    });
    stockUsage.withStock.add(`${fixture.businessId}|${producto.id}`);
    const auditBefore = store.audit.length;

    const failure = await service
      .update(session, producto.id, {
        sku: 'REF-001',
        name: 'Café molido',
        categoryId: null,
        baseUnitId: caja.id,
        soldByWeight: false,
      })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ProductHasStockError);
    expect((failure as ProductHasStockError).field).toBe('baseUnitId');
    expect((failure as Error).message).toBe(CATALOG_ERROR_MESSAGES.productHasStock);
    expect(store.products.find((row) => row.id === producto.id)?.baseUnitId).toBe(unidad.id);
    expect(store.audit).toHaveLength(auditBefore);
  });

  it('refuses a product that already holds stock from stopping being sold by weight (S23)', async () => {
    const { service, session, store, fixture, unidad, stockUsage } = await withUnits();
    const producto = await service.create(session, {
      sku: 'QUESO-001',
      name: 'Queso',
      categoryId: null,
      baseUnitId: unidad.id,
      type: 'stockable',
      soldByWeight: true,
    });
    stockUsage.withStock.add(`${fixture.businessId}|${producto.id}`);

    const failure = await service
      .update(session, producto.id, {
        sku: 'QUESO-001',
        name: 'Queso',
        categoryId: null,
        baseUnitId: unidad.id,
        soldByWeight: false,
      })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ProductHasStockError);
    expect((failure as ProductHasStockError).field).toBe('soldByWeight');
    expect(store.products.find((row) => row.id === producto.id)?.soldByWeight).toBe(true);

    // A product with stock still accepts every other edit, and turning the weight rule
    // on is not a reinterpretation of the stored quantities.
    await expect(
      service.update(session, producto.id, {
        sku: 'QUESO-001',
        name: 'Queso fresco',
        categoryId: null,
        baseUnitId: unidad.id,
        soldByWeight: true,
      }),
    ).resolves.toMatchObject({ name: 'Queso fresco' });
    // The port is asked only when the base unit or the weight rule changes.
    expect(stockUsage.asked).toHaveLength(1);
  });

  it('answers a product that does not exist as missing', async () => {
    const { service, session } = await withUnits();

    await expect(
      service.get(session, '00000000-0000-4000-8000-000000000000'),
    ).rejects.toBeInstanceOf(UnknownProductError);
    await expect(
      service.deactivate(session, '00000000-0000-4000-8000-000000000000'),
    ).rejects.toBeInstanceOf(UnknownProductError);
  });

  it('refuses an edit that names another kind of product, writing nothing (S14)', async () => {
    const { service, session, store, unidad } = await withUnits();
    const created = await service.create(session, {
      sku: 'REF-001',
      name: 'Café molido',
      categoryId: null,
      baseUnitId: unidad.id,
      type: 'stockable',
      soldByWeight: false,
    });
    const auditBefore = store.audit.length;

    await expect(
      service.update(session, created.id, {
        sku: 'REF-001',
        name: 'Café molido',
        categoryId: null,
        baseUnitId: unidad.id,
        soldByWeight: false,
        type: 'service',
      }),
    ).rejects.toBeInstanceOf(ProductTypeChangeError);
    expect(store.products[0]?.type).toBe('stockable');
    expect(store.audit).toHaveLength(auditBefore);

    // Naming the stored kind is not a change and the edit goes through.
    await expect(
      service.update(session, created.id, {
        sku: 'REF-001',
        name: 'Café molido',
        categoryId: null,
        baseUnitId: unidad.id,
        soldByWeight: false,
        type: 'stockable',
      }),
    ).resolves.toMatchObject({ type: 'stockable' });
  });
});

describe('the state of a product (S10)', () => {
  it('deactivates and reactivates without deleting, auditing each state', async () => {
    const { service, session, store, unidad } = await withUnits();
    const created = await service.create(session, {
      sku: 'REF-001',
      name: 'Café molido',
      categoryId: null,
      baseUnitId: unidad.id,
      type: 'stockable',
      soldByWeight: false,
    });

    expect((await service.deactivate(session, created.id)).isActive).toBe(false);
    expect((await service.reactivate(session, created.id)).isActive).toBe(true);
    expect(store.products).toHaveLength(1);
    expect(
      store.audit.filter((entry) => entry.event.startsWith('product_')).map((entry) => entry.event),
    ).toEqual(['product_created', 'product_deactivated', 'product_reactivated']);
    expect(store.audit.at(-1)).toMatchObject({
      oldValues: { isActive: false },
      newValues: { isActive: true },
    });
  });

  it('keeps the SKU taken after deactivation', async () => {
    const { service, session, unidad } = await withUnits();
    const created = await service.create(session, {
      sku: 'REF-001',
      name: 'Café molido',
      categoryId: null,
      baseUnitId: unidad.id,
      type: 'stockable',
      soldByWeight: false,
    });
    await service.deactivate(session, created.id);

    await expect(
      service.create(session, {
        sku: 'ref-001',
        name: 'Otro',
        categoryId: null,
        baseUnitId: unidad.id,
        type: 'stockable',
        soldByWeight: false,
      }),
    ).rejects.toBeInstanceOf(DuplicateSkuError);
  });
});

describe('permissions of the product surface (S12)', () => {
  it('lets a cashier read and refuses the write, changing nothing', async () => {
    const { service, session, store, fixture, unidad } = await withUnits();
    const created = await service.create(session, {
      sku: 'REF-001',
      name: 'Café molido',
      categoryId: null,
      baseUnitId: unidad.id,
      type: 'stockable',
      soldByWeight: false,
    });

    fixture.setRole(fixture.owner.id, 'cashier');
    await expect(service.list(session, { limit: 10 })).resolves.toMatchObject({
      products: [{ sku: 'REF-001' }],
    });
    await expect(service.get(session, created.id)).resolves.toMatchObject({ sku: 'REF-001' });

    const auditBefore = store.audit.length;
    await expect(
      service.create(session, {
        sku: 'REF-002',
        name: 'Otro',
        categoryId: null,
        baseUnitId: unidad.id,
        type: 'stockable',
        soldByWeight: false,
      }),
    ).rejects.toBeInstanceOf(CatalogForbiddenError);
    expect(store.products).toHaveLength(1);
    expect(store.audit).toHaveLength(auditBefore);
  });

  it('exports the token the module wires the service with', () => {
    expect(typeof PRODUCT_SERVICE).toBe('symbol');
  });
});
