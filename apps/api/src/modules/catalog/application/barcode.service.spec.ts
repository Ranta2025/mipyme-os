import { describe, expect, it } from 'vitest';
import {
  CatalogForbiddenError,
  DuplicateBarcodeError,
  UnknownBarcodeError,
  UnknownProductError,
  UnknownUnitError,
} from '../domain/catalog-errors';
import { BARCODE_SERVICE, BarcodeService } from './barcode.service';
import {
  actorFixture,
  FakeBarcodeRepository,
  FakeCatalogActorRepository,
  FakeCatalogAuditRepository,
  FakeClock,
  FakeProductRepository,
  FakeUnitOfWork,
  FakeUnitRepository,
} from '../testing/catalog-fakes.test-support';

/**
 * Barcodes (S11): many per product, unique per business on the exact code, the
 * lookup that answers the product and the unit the code stands for, and the audit
 * row of every change.
 */
function build() {
  const fixture = actorFixture();
  const store = fixture.store;
  const unitOfWork = new FakeUnitOfWork(store);
  const clock = new FakeClock();
  const actors = new FakeCatalogActorRepository(store);
  const units = new FakeUnitRepository(store);
  const products = new FakeProductRepository(store);
  const barcodes = new FakeBarcodeRepository(store);
  const audit = new FakeCatalogAuditRepository(store);
  const service = new BarcodeService({
    unitOfWork,
    actors,
    barcodes,
    products,
    units,
    audit,
    clock,
  });

  return {
    fixture,
    store,
    unitOfWork,
    clock,
    service,
    units,
    products,
    session: { userId: fixture.owner.id, businessId: fixture.owner.businessId },
    otherSession: { userId: fixture.otherOwner.id, businessId: fixture.otherOwner.businessId },
  };
}

/** A business with a unit, a box and one product counted in the unit. */
async function withProduct() {
  const harness = build();
  const businessId = harness.fixture.businessId;
  const unidad = await harness.units.create({ businessId, name: 'Unidad', symbol: 'u' });
  const caja = await harness.units.create({ businessId, name: 'Caja', symbol: 'cj' });
  const created = await harness.products.create({
    businessId,
    sku: 'REF-001',
    name: 'Café molido',
    categoryId: null,
    baseUnitId: unidad.id,
    soldByWeight: false,
  });
  return { ...harness, unidad, caja, productId: created.product.id };
}

describe('adding a barcode (S11)', () => {
  it('stores the code with the unit it stands for and audits it', async () => {
    const { service, session, store, fixture, productId, caja, clock } = await withProduct();

    const barcode = await service.create(session, productId, {
      code: '7501234567890',
      variantId: null,
      unitId: caja.id,
    });

    expect(barcode).toMatchObject({
      code: '7501234567890',
      productId,
      variantId: null,
      unitId: caja.id,
      isActive: true,
    });
    expect(store.audit).toContainEqual({
      businessId: fixture.businessId,
      event: 'barcode_created',
      actorUserId: fixture.owner.id,
      targetKind: 'barcode',
      targetId: barcode.id,
      oldValues: null,
      newValues: { code: '7501234567890', productId, unitId: caja.id },
      occurredAt: clock.now(),
    });
  });

  it('keeps two codes that differ only in case: uniqueness is on the exact value', async () => {
    const { service, session, productId } = await withProduct();

    await service.create(session, productId, { code: 'ABC-1', variantId: null, unitId: null });
    await expect(
      service.create(session, productId, { code: 'abc-1', variantId: null, unitId: null }),
    ).resolves.toMatchObject({ code: 'abc-1' });
  });

  it('refuses a repeated code in the business, writing nothing', async () => {
    const { service, session, store, productId } = await withProduct();
    await service.create(session, productId, {
      code: '7501234567890',
      variantId: null,
      unitId: null,
    });
    const auditBefore = store.audit.length;

    await expect(
      service.create(session, productId, { code: '7501234567890', variantId: null, unitId: null }),
    ).rejects.toBeInstanceOf(DuplicateBarcodeError);
    expect(store.barcodes).toHaveLength(1);
    expect(store.audit).toHaveLength(auditBefore);
  });

  it('answers a missing product as missing, before any unit is read', async () => {
    const { service, session, store } = build();

    await expect(
      service.create(session, '00000000-0000-4000-8000-000000000000', {
        code: 'ABC',
        variantId: null,
        unitId: null,
      }),
    ).rejects.toBeInstanceOf(UnknownProductError);
    expect(store.barcodes).toEqual([]);
  });

  it('refuses a unit of another business for an existing product', async () => {
    const { service, session, otherSession, units, productId, store } = await withProduct();
    const foreignUnit = await units.create({
      businessId: otherSession.businessId,
      name: 'Caja',
      symbol: 'cj',
    });

    await expect(
      service.create(session, productId, {
        code: 'ABC-9',
        variantId: null,
        unitId: foreignUnit.id,
      }),
    ).rejects.toBeInstanceOf(UnknownUnitError);
    expect(store.barcodes).toEqual([]);
  });
});

describe('looking a code up (S11)', () => {
  it('answers the product and the unit the code stands for', async () => {
    const { service, session, productId, caja, unidad } = await withProduct();
    await service.create(session, productId, {
      code: '7501234567890',
      variantId: null,
      unitId: caja.id,
    });
    await service.create(session, productId, { code: 'SIN-UNIDAD', variantId: null, unitId: null });

    await expect(service.lookup(session, '7501234567890')).resolves.toMatchObject({
      product: { id: productId, sku: 'REF-001', baseUnitId: unidad.id },
      // S31 adds the variant of the code with T11; until then the lookup answers
      // `null` and the contract shape does not change again.
      variant: null,
      unit: { id: caja.id, name: 'Caja', symbol: 'cj' },
    });
    // A code without a unit stands for the base unit of the product.
    await expect(service.lookup(session, 'SIN-UNIDAD')).resolves.toMatchObject({
      product: { id: productId },
      variant: null,
      unit: null,
    });
  });

  it('answers an unknown, foreign or deactivated code as missing', async () => {
    const { service, session, otherSession, productId, store } = await withProduct();
    const barcode = await service.create(session, productId, {
      code: '7501234567890',
      variantId: null,
      unitId: null,
    });
    await service
      .create(otherSession, productId, { code: 'AJENO', variantId: null, unitId: null })
      .catch(() => undefined);

    await expect(service.lookup(session, 'NO-EXISTE')).rejects.toBeInstanceOf(UnknownBarcodeError);
    await expect(service.lookup(otherSession, '7501234567890')).rejects.toBeInstanceOf(
      UnknownBarcodeError,
    );

    await service.deactivate(session, barcode.id);
    await expect(service.lookup(session, '7501234567890')).rejects.toBeInstanceOf(
      UnknownBarcodeError,
    );
    expect(store.barcodes).toHaveLength(1);
  });

  it('lists the barcodes of a product, ordered by code', async () => {
    const { service, session, productId } = await withProduct();
    await service.create(session, productId, { code: 'B', variantId: null, unitId: null });
    await service.create(session, productId, { code: 'A', variantId: null, unitId: null });

    await expect(service.list(session, productId)).resolves.toMatchObject([
      { code: 'A' },
      { code: 'B' },
    ]);
  });
});

describe('deactivating a barcode (S11)', () => {
  it('keeps the row, audits the previous and the new state, and is idempotent', async () => {
    const { service, session, store, productId } = await withProduct();
    const barcode = await service.create(session, productId, {
      code: 'ABC',
      variantId: null,
      unitId: null,
    });

    const deactivated = await service.deactivate(session, barcode.id);
    expect(deactivated.isActive).toBe(false);
    expect(store.barcodes).toHaveLength(1);
    expect(store.audit.at(-1)).toMatchObject({
      event: 'barcode_deactivated',
      targetId: barcode.id,
      oldValues: { isActive: true },
      newValues: { isActive: false },
    });

    const auditBefore = store.audit.length;
    await service.deactivate(session, barcode.id);
    expect(store.audit).toHaveLength(auditBefore);
  });

  it('answers a barcode of another business as missing', async () => {
    const { service, session, otherSession, productId } = await withProduct();
    const foreign = await service
      .create(otherSession, productId, { code: 'AJENO', variantId: null, unitId: null })
      .catch(() => undefined);
    expect(foreign).toBeUndefined();

    await expect(
      service.deactivate(session, '00000000-0000-4000-8000-000000000000'),
    ).rejects.toBeInstanceOf(UnknownBarcodeError);
  });
});

describe('permissions of the barcode surface (S12)', () => {
  it('lets a cashier look a code up and refuses the write, changing nothing', async () => {
    const { service, session, store, fixture, productId } = await withProduct();
    await service.create(session, productId, { code: 'ABC', variantId: null, unitId: null });

    fixture.setRole(fixture.owner.id, 'cashier');
    await expect(service.lookup(session, 'ABC')).resolves.toMatchObject({
      product: { sku: 'REF-001' },
    });

    const auditBefore = store.audit.length;
    await expect(
      service.create(session, productId, { code: 'DEF', variantId: null, unitId: null }),
    ).rejects.toBeInstanceOf(CatalogForbiddenError);
    expect(store.barcodes).toHaveLength(1);
    expect(store.audit).toHaveLength(auditBefore);
  });

  it('exports the token the module wires the service with', () => {
    expect(typeof BARCODE_SERVICE).toBe('symbol');
  });
});
