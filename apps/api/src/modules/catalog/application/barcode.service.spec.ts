import { CATALOG_ERROR_MESSAGES } from '@mipyme-os/contracts';
import { describe, expect, it } from 'vitest';
import {
  BarcodeVariantNotAllowedError,
  BarcodeVariantRequiredError,
  CatalogForbiddenError,
  DuplicateBarcodeError,
  UnknownBarcodeError,
  UnknownProductError,
  UnknownUnitError,
  UnknownVariantError,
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
  FakeVariantRepository,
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
  const variants = new FakeVariantRepository(store);
  const barcodes = new FakeBarcodeRepository(store);
  const audit = new FakeCatalogAuditRepository(store);
  const service = new BarcodeService({
    unitOfWork,
    actors,
    barcodes,
    products,
    variants,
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
    variants,
    session: { userId: fixture.owner.id, businessId: fixture.owner.businessId },
    otherSession: { userId: fixture.otherOwner.id, businessId: fixture.otherOwner.businessId },
  };
}

/** A business with a unit, a box and one product counted in the unit. */
async function withProduct(type: 'stockable' | 'service' | 'combo' = 'stockable') {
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
    type,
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
      newValues: { code: '7501234567890', productId, variantId: null, unitId: caja.id },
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

  it('refuses a unit other than the base unit on a service or a combo (S29)', async () => {
    for (const type of ['service', 'combo'] as const) {
      const { service, session, store, productId, unidad, caja } = await withProduct(type);

      await expect(
        service.create(session, productId, {
          code: 'CON-CAJA',
          variantId: null,
          unitId: caja.id,
        }),
      ).rejects.toMatchObject({ message: CATALOG_ERROR_MESSAGES.barcodeUnitNotAllowed });
      expect(store.barcodes, type).toEqual([]);

      // `null` means the base unit, so both spellings are accepted.
      await expect(
        service.create(session, productId, { code: 'CON-BASE', variantId: null, unitId: null }),
      ).resolves.toMatchObject({ unitId: null });
      await expect(
        service.create(session, productId, {
          code: 'CON-BASE-2',
          variantId: null,
          unitId: unidad.id,
        }),
      ).resolves.toMatchObject({ unitId: unidad.id });
    }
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

describe('barcodes and variants (S31)', () => {
  /** Two stockable products with a variant each, and one product without variants. */
  async function withVariants() {
    const harness = await withProduct();
    const businessId = harness.fixture.businessId;
    const variant = await harness.variants.create({
      businessId,
      productId: harness.productId,
      sku: 'CAM-M',
      name: 'M',
      attributes: { Talla: 'M' },
      attributesKey: '[["talla","m"]]',
    });
    const other = await harness.products.create({
      businessId,
      sku: 'PANT-001',
      name: 'Pantalón',
      categoryId: null,
      baseUnitId: harness.unidad.id,
      type: 'stockable',
      soldByWeight: false,
    });
    const foreignVariant = await harness.variants.create({
      businessId,
      productId: other.product.id,
      sku: 'PANT-M',
      name: 'M',
      attributes: { Talla: 'M' },
      attributesKey: '[["talla","m"]]',
    });
    const plain = await harness.products.create({
      businessId,
      sku: 'GORRA-001',
      name: 'Gorra',
      categoryId: null,
      baseUnitId: harness.unidad.id,
      type: 'stockable',
      soldByWeight: false,
    });
    return {
      ...harness,
      variant,
      otherProductId: other.product.id,
      foreignVariant,
      plainProductId: plain.product.id,
    };
  }

  it('stores the variant the code stands for and locks it inside its product', async () => {
    const { service, session, store, fixture, productId, variant, variants, clock } =
      await withVariants();

    const barcode = await service.create(session, productId, {
      code: 'CAM-M-CODE',
      variantId: variant.id,
      unitId: null,
    });

    expect(barcode.variantId).toBe(variant.id);
    expect(variants.referenced).toContainEqual({
      id: variant.id,
      businessId: fixture.businessId,
      productId,
      strength: 'share',
    });
    expect(store.audit).toContainEqual({
      businessId: fixture.businessId,
      event: 'barcode_created',
      actorUserId: fixture.owner.id,
      targetKind: 'barcode',
      targetId: barcode.id,
      oldValues: null,
      newValues: {
        code: 'CAM-M-CODE',
        productId,
        variantId: variant.id,
        unitId: null,
      },
      occurredAt: clock.now(),
    });
  });

  it('takes the product row share before reading the variant count (S6, S31)', async () => {
    const { service, session, products, fixture, productId, variant } = await withVariants();

    await service.create(session, productId, {
      code: 'CAM-M-CODE',
      variantId: variant.id,
      unitId: null,
    });

    // The lock makes the count and the insert one decision: a variant created in
    // another unit of work takes the same product row `update`, so it cannot
    // commit between the count of this one and its barcode (S6, S31).
    expect(products.lockedRows).toEqual([
      { businessId: fixture.businessId, productIds: [productId], strength: 'share' },
    ]);
  });

  it('requires a variant for a product that has variants, writing nothing', async () => {
    const { service, session, store, productId } = await withVariants();
    const auditBefore = store.audit.length;

    await expect(
      service.create(session, productId, { code: 'CAM-SIN', variantId: null, unitId: null }),
    ).rejects.toBeInstanceOf(BarcodeVariantRequiredError);
    expect(store.barcodes).toEqual([]);
    expect(store.audit).toHaveLength(auditBefore);
  });

  it('answers a variant of another product or an unknown one as missing', async () => {
    const { service, session, store, productId, foreignVariant } = await withVariants();

    await expect(
      service.create(session, productId, {
        code: 'CAM-AJENA',
        variantId: foreignVariant.id,
        unitId: null,
      }),
    ).rejects.toBeInstanceOf(UnknownVariantError);
    await expect(
      service.create(session, productId, {
        code: 'CAM-NADA',
        variantId: '00000000-0000-4000-8000-000000000000',
        unitId: null,
      }),
    ).rejects.toBeInstanceOf(UnknownVariantError);
    expect(store.barcodes).toEqual([]);
  });

  it('refuses a variant on a product that has none', async () => {
    const { service, session, store, plainProductId, foreignVariant } = await withVariants();

    await expect(
      service.create(session, plainProductId, {
        code: 'GORRA-CODE',
        variantId: foreignVariant.id,
        unitId: null,
      }),
    ).rejects.toBeInstanceOf(BarcodeVariantNotAllowedError);
    expect(store.barcodes).toEqual([]);

    await expect(
      service.create(session, plainProductId, {
        code: 'GORRA-CODE',
        variantId: null,
        unitId: null,
      }),
    ).resolves.toMatchObject({ variantId: null });
  });

  it('answers the variant of the code in the lookup, even when it is inactive', async () => {
    const { service, session, fixture, variants, productId, variant, caja } = await withVariants();
    await service.create(session, productId, {
      code: 'CAM-M-CODE',
      variantId: variant.id,
      unitId: caja.id,
    });

    await expect(service.lookup(session, 'CAM-M-CODE')).resolves.toMatchObject({
      product: { id: productId },
      variant: { id: variant.id, sku: 'CAM-M', attributes: { Talla: 'M' }, isActive: true },
      unit: { id: caja.id },
    });

    // S31: a deactivated variant still resolves, flagged by `isActive`.
    await variants.setActive({
      id: variant.id,
      businessId: fixture.businessId,
      isActive: false,
    });
    await expect(service.lookup(session, 'CAM-M-CODE')).resolves.toMatchObject({
      variant: { id: variant.id, isActive: false },
    });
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
