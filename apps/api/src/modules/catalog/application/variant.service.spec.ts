import { CATALOG_ERROR_MESSAGES } from '@mipyme-os/contracts';
import { describe, expect, it } from 'vitest';
import {
  CatalogForbiddenError,
  DuplicateSkuError,
  DuplicateVariantCombinationError,
  UnknownProductError,
  UnknownVariantError,
  VariantRequiresStockableProductError,
} from '../domain/catalog-errors';
import { VARIANT_SERVICE, VariantService } from './variant.service';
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
 * Variants of a stockable product (S30, S33).
 *
 * The rules the use case owns: only a stockable product has variants, the SKU
 * shares the namespace of the products of the business, the attribute
 * combination is unique per product ignoring case and order of keys, and every
 * change appends its audit row with the fields that moved.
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
  const service = new VariantService({
    unitOfWork,
    actors,
    products,
    variants,
    barcodes,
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

/** A unit, a box and one stockable product counted in the unit. */
async function withProduct(type: 'stockable' | 'service' | 'combo' = 'stockable') {
  const harness = build();
  const businessId = harness.fixture.businessId;
  const unidad = await harness.units.create({ businessId, name: 'Unidad', symbol: 'u' });
  const caja = await harness.units.create({ businessId, name: 'Caja', symbol: 'cj' });
  const created = await harness.products.create({
    businessId,
    sku: 'REF-001',
    name: 'Camisa',
    categoryId: null,
    baseUnitId: unidad.id,
    type,
    soldByWeight: false,
  });
  return { ...harness, unidad, caja, productId: created.product.id };
}

describe('creating a variant (S30)', () => {
  it('trims its text, stores the canonical combination and audits the new state', async () => {
    const { service, session, store, fixture, productId, clock } = await withProduct();

    const created = await service.create(session, productId, {
      sku: ' CAM-M-ROJO ',
      name: ' M / Rojo ',
      attributes: { ' Talla ': ' M ', Color: ' Rojo ' },
    });

    expect(created).toMatchObject({
      productId,
      sku: 'CAM-M-ROJO',
      name: 'M / Rojo',
      attributes: { Talla: 'M', Color: 'Rojo' },
      isActive: true,
    });
    expect(store.variants[0]?.attributesKey).toBe('[["color","rojo"],["talla","m"]]');
    expect(store.audit).toContainEqual({
      businessId: fixture.businessId,
      event: 'variant_created',
      actorUserId: fixture.owner.id,
      targetKind: 'variant',
      targetId: created.id,
      oldValues: null,
      newValues: {
        sku: 'CAM-M-ROJO',
        name: 'M / Rojo',
        attributes: '{"Color":"Rojo","Talla":"M"}',
        isActive: true,
      },
      occurredAt: clock.now(),
    });
  });

  it('refuses a service or a combo product and writes nothing', async () => {
    for (const type of ['service', 'combo'] as const) {
      const { service, session, store, productId } = await withProduct(type);
      const auditBefore = store.audit.length;

      await expect(
        service.create(session, productId, {
          sku: 'CAM-M',
          name: 'M',
          attributes: { Talla: 'M' },
        }),
      ).rejects.toBeInstanceOf(VariantRequiresStockableProductError);
      expect(store.variants, type).toEqual([]);
      expect(store.audit).toHaveLength(auditBefore);
    }
  });

  it('refuses the first variant while an active code names no variant (S31)', async () => {
    const { service, session, store, fixture, productId, barcodes } = await withProduct();
    const barcode = await barcodes.create({
      businessId: fixture.businessId,
      productId,
      code: 'CAM-CODE',
      variantId: null,
      unitId: null,
    });
    const auditBefore = store.audit.length;

    await expect(
      service.create(session, productId, {
        sku: 'CAM-M',
        name: 'M',
        attributes: { Talla: 'M' },
      }),
    ).rejects.toMatchObject({ message: CATALOG_ERROR_MESSAGES.variantlessBarcode });
    expect(store.variants).toEqual([]);
    expect(store.audit).toHaveLength(auditBefore);

    // Deactivating the code leaves the product free to receive its first variant.
    await barcodes.setActive({ id: barcode.id, businessId: fixture.businessId, isActive: false });
    await expect(
      service.create(session, productId, {
        sku: 'CAM-M',
        name: 'M',
        attributes: { Talla: 'M' },
      }),
    ).resolves.toMatchObject({ sku: 'CAM-M' });
    expect(store.variants).toHaveLength(1);
  });

  it('refuses the first variant of a product a combo uses without a variant (S32)', async () => {
    const { service, session, store, fixture, unidad, productId, combos, products } =
      await withProduct();
    const combo = await products.create({
      businessId: fixture.businessId,
      sku: 'COMBO-001',
      name: 'Combo desayuno',
      categoryId: null,
      baseUnitId: unidad.id,
      type: 'combo',
      soldByWeight: false,
    });
    await combos.replace({
      businessId: fixture.businessId,
      comboProductId: combo.product.id,
      components: [{ productId, variantId: null, quantity: '1', position: 0 }],
    });
    const auditBefore = store.audit.length;

    await expect(
      service.create(session, productId, {
        sku: 'CAM-M',
        name: 'M',
        attributes: { Talla: 'M' },
      }),
    ).rejects.toMatchObject({ message: CATALOG_ERROR_MESSAGES.variantlessComboComponent });
    expect(store.variants).toEqual([]);
    expect(store.audit).toHaveLength(auditBefore);
  });

  it('answers an unknown product as missing', async () => {
    const { service, session, store } = build();

    await expect(
      service.create(session, '00000000-0000-4000-8000-000000000000', {
        sku: 'CAM-M',
        name: 'M',
        attributes: { Talla: 'M' },
      }),
    ).rejects.toBeInstanceOf(UnknownProductError);
    expect(store.variants).toEqual([]);
  });

  it('refuses a combination the product already has, ignoring case and key order', async () => {
    const { service, session, store, productId } = await withProduct();
    await service.create(session, productId, {
      sku: 'CAM-M-ROJO',
      name: 'M / Rojo',
      attributes: { Talla: 'M', Color: 'Rojo' },
    });
    const auditBefore = store.audit.length;

    await expect(
      service.create(session, productId, {
        sku: 'CAM-M-ROJO-2',
        name: 'Rojo / M',
        attributes: { color: 'rojo', talla: 'm' },
      }),
    ).rejects.toBeInstanceOf(DuplicateVariantCombinationError);
    expect(store.variants).toHaveLength(1);
    expect(store.audit).toHaveLength(auditBefore);
  });

  it('refuses a SKU another product or variant of the business already holds', async () => {
    const { service, session, store, productId } = await withProduct();

    await expect(
      service.create(session, productId, {
        sku: 'ref-001',
        name: 'M',
        attributes: { Talla: 'M' },
      }),
    ).rejects.toBeInstanceOf(DuplicateSkuError);

    await service.create(session, productId, {
      sku: 'CAM-M',
      name: 'M',
      attributes: { Talla: 'M' },
    });
    await expect(
      service.create(session, productId, {
        sku: 'cam-m',
        name: 'L',
        attributes: { Talla: 'L' },
      }),
    ).rejects.toBeInstanceOf(DuplicateSkuError);
    expect(store.variants).toHaveLength(1);
  });

  it('asks for manageCatalog: a cashier cannot create a variant', async () => {
    const { service, session, store, fixture, productId } = await withProduct();
    fixture.setRole(fixture.owner.id, 'cashier');

    await expect(
      service.create(session, productId, {
        sku: 'CAM-M',
        name: 'M',
        attributes: { Talla: 'M' },
      }),
    ).rejects.toBeInstanceOf(CatalogForbiddenError);
    expect(store.variants).toEqual([]);
    expect(store.audit.some((entry) => entry.event.startsWith('variant_'))).toBe(false);
  });
});

describe('reading variants (S30, S33)', () => {
  it('lists them ordered by name and reads one of a deactivated product', async () => {
    const { service, session, productId, products, fixture } = await withProduct();
    const rojo = await service.create(session, productId, {
      sku: 'CAM-ROJO',
      name: 'Rojo',
      attributes: { Color: 'Rojo' },
    });
    const azul = await service.create(session, productId, {
      sku: 'CAM-AZUL',
      name: 'azul',
      attributes: { Color: 'Azul' },
    });
    await products.setActive({
      id: productId,
      businessId: fixture.businessId,
      isActive: false,
    });

    // S33: deactivating a product keeps its variants, and they can still be read.
    await expect(service.list(session, productId)).resolves.toMatchObject([
      { id: azul.id },
      { id: rojo.id },
    ]);
    await expect(service.get(session, rojo.id)).resolves.toMatchObject({ id: rojo.id });
  });

  it('answers an unknown, malformed or foreign variant as missing', async () => {
    const { service, session, otherSession, productId } = await withProduct();
    const own = await service.create(session, productId, {
      sku: 'CAM-M',
      name: 'M',
      attributes: { Talla: 'M' },
    });

    await expect(
      service.get(session, '00000000-0000-4000-8000-000000000000'),
    ).rejects.toBeInstanceOf(UnknownVariantError);
    await expect(service.get(otherSession, own.id)).rejects.toBeInstanceOf(UnknownVariantError);
  });
});

describe('editing a variant (S30)', () => {
  it('audits only the fields that changed, and nothing when nothing changes', async () => {
    const { service, session, store, productId } = await withProduct();
    const created = await service.create(session, productId, {
      sku: 'CAM-M',
      name: 'M',
      attributes: { Talla: 'M' },
    });

    const updated = await service.update(session, created.id, {
      sku: 'CAM-M',
      name: 'Talla M',
      attributes: { Talla: 'M' },
    });
    expect(updated).toMatchObject({ name: 'Talla M' });
    expect(store.audit.at(-1)).toMatchObject({
      event: 'variant_updated',
      targetKind: 'variant',
      targetId: created.id,
      oldValues: { name: 'M' },
      newValues: { name: 'Talla M' },
    });

    const auditBefore = store.audit.length;
    await service.update(session, created.id, {
      sku: 'CAM-M',
      name: 'Talla M',
      attributes: { Talla: 'M' },
    });
    expect(store.audit).toHaveLength(auditBefore);

    await expect(
      service.update(session, created.id, {
        sku: 'CAM-L',
        name: 'Talla L',
        attributes: { Talla: 'L' },
      }),
    ).resolves.toMatchObject({ sku: 'CAM-L', name: 'Talla L', attributes: { Talla: 'L' } });
    expect(store.audit.at(-1)).toMatchObject({
      oldValues: {
        sku: 'CAM-M',
        name: 'Talla M',
        attributes: '{"Talla":"M"}',
      },
      newValues: {
        sku: 'CAM-L',
        name: 'Talla L',
        attributes: '{"Talla":"L"}',
      },
    });
  });

  it('refuses a combination of another variant of the product', async () => {
    const { service, session, store, productId } = await withProduct();
    await service.create(session, productId, {
      sku: 'CAM-M',
      name: 'M',
      attributes: { Talla: 'M' },
    });
    const other = await service.create(session, productId, {
      sku: 'CAM-L',
      name: 'L',
      attributes: { Talla: 'L' },
    });
    const auditBefore = store.audit.length;

    await expect(
      service.update(session, other.id, {
        sku: 'CAM-L',
        name: 'L',
        attributes: { talla: 'm' },
      }),
    ).rejects.toBeInstanceOf(DuplicateVariantCombinationError);
    expect(store.audit).toHaveLength(auditBefore);
  });

  it('answers a variant of another business as missing', async () => {
    const { service, session, otherSession, productId } = await withProduct();
    const created = await service.create(session, productId, {
      sku: 'CAM-M',
      name: 'M',
      attributes: { Talla: 'M' },
    });

    await expect(
      service.update(otherSession, created.id, {
        sku: 'CAM-M',
        name: 'M',
        attributes: { Talla: 'M' },
      }),
    ).rejects.toBeInstanceOf(UnknownVariantError);
  });
});

describe('the state of a variant (S30, S33)', () => {
  it('deactivates and reactivates without deleting, auditing each state', async () => {
    const { service, session, store, productId } = await withProduct();
    const created = await service.create(session, productId, {
      sku: 'CAM-M',
      name: 'M',
      attributes: { Talla: 'M' },
    });

    expect((await service.deactivate(session, created.id)).isActive).toBe(false);
    expect(store.audit.at(-1)).toMatchObject({
      event: 'variant_deactivated',
      targetId: created.id,
      oldValues: { isActive: true },
      newValues: { isActive: false },
    });

    // Repeating the state is not a change: no second audit row (S33).
    const auditBefore = store.audit.length;
    expect((await service.deactivate(session, created.id)).isActive).toBe(false);
    expect(store.audit).toHaveLength(auditBefore);

    expect((await service.reactivate(session, created.id)).isActive).toBe(true);
    expect(store.audit.at(-1)).toMatchObject({
      event: 'variant_reactivated',
      oldValues: { isActive: false },
      newValues: { isActive: true },
    });
    expect(store.variants).toHaveLength(1);
  });

  it('answers an unknown variant as missing on every state action', async () => {
    const { service, session } = await withProduct();

    await expect(
      service.deactivate(session, '00000000-0000-4000-8000-000000000000'),
    ).rejects.toBeInstanceOf(UnknownVariantError);
    await expect(
      service.reactivate(session, '00000000-0000-4000-8000-000000000000'),
    ).rejects.toBeInstanceOf(UnknownVariantError);
  });

  it('exports the token the module wires the service with', () => {
    expect(typeof VARIANT_SERVICE).toBe('symbol');
  });
});
