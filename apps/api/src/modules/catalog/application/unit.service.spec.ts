import { CATALOG_ERROR_MESSAGES, CATALOG_VALIDATION_MESSAGES } from '@mipyme-os/contracts';
import { describe, expect, it } from 'vitest';
import {
  CatalogForbiddenError,
  CatalogValidationError,
  DuplicateUnitConversionError,
  DuplicateUnitError,
  UnitConversionInUseError,
  UnknownConversionError,
  UnknownUnitError,
} from '../domain/catalog-errors';
import { UNIT_SERVICE, UnitService } from './unit.service';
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
 * Units and conversions (S9): the exact decimal factor, the pair that can only be
 * added, the freeze once a product or a barcode uses the pair, and the audit row
 * of each change.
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
  const service = new UnitService({ unitOfWork, actors, units, audit, clock });

  return {
    fixture,
    store,
    unitOfWork,
    clock,
    service,
    units,
    products,
    barcodes,
    session: { userId: fixture.owner.id, businessId: fixture.owner.businessId },
    otherSession: { userId: fixture.otherOwner.id, businessId: fixture.otherOwner.businessId },
  };
}

describe('units (S9)', () => {
  it('lists the units by name and audits a creation with its new state', async () => {
    const { service, session, store, fixture, clock } = build();
    await service.create(session, { name: 'Unidad', symbol: 'u' });
    const caja = await service.create(session, { name: 'Caja', symbol: 'cj' });

    const units = await service.list(session);

    expect(units.map((unit) => unit.name)).toEqual(['Caja', 'Unidad']);
    expect(store.audit).toContainEqual({
      businessId: fixture.businessId,
      event: 'unit_created',
      actorUserId: fixture.owner.id,
      targetKind: 'unit',
      targetId: caja.id,
      oldValues: null,
      newValues: { name: 'Caja', symbol: 'cj' },
      occurredAt: clock.now(),
    });
  });

  it('refuses a name or a symbol that already exists, ignoring case', async () => {
    const { service, session, store } = build();
    await service.create(session, { name: 'Caja', symbol: 'cj' });

    await expect(service.create(session, { name: 'caja', symbol: 'caja2' })).rejects.toBeInstanceOf(
      DuplicateUnitError,
    );
    await expect(service.create(session, { name: 'Caja 2', symbol: 'CJ' })).rejects.toBeInstanceOf(
      DuplicateUnitError,
    );
    expect(store.units).toHaveLength(1);
  });

  it('edits a unit, auditing the previous and the new values', async () => {
    const { service, session, store } = build();
    const unit = await service.create(session, { name: 'Caja', symbol: 'cj' });

    const updated = await service.update(session, unit.id, { name: 'Cajón', symbol: 'cjn' });

    expect(updated).toMatchObject({ name: 'Cajón', symbol: 'cjn' });
    expect(store.audit.at(-1)).toMatchObject({
      event: 'unit_updated',
      targetId: unit.id,
      oldValues: { name: 'Caja', symbol: 'cj' },
      newValues: { name: 'Cajón', symbol: 'cjn' },
    });

    const auditBefore = store.audit.length;
    await service.update(session, unit.id, { name: 'Cajón', symbol: 'cjn' });
    expect(store.audit).toHaveLength(auditBefore);
  });

  it('deactivates and reactivates without deleting, auditing each state', async () => {
    const { service, session, store } = build();
    const unit = await service.create(session, { name: 'Caja', symbol: 'cj' });

    expect((await service.deactivate(session, unit.id)).isActive).toBe(false);
    expect((await service.reactivate(session, unit.id)).isActive).toBe(true);
    expect(store.units).toHaveLength(1);
    expect(store.audit.map((entry) => entry.event)).toEqual([
      'unit_created',
      'unit_deactivated',
      'unit_reactivated',
    ]);
    expect(store.audit.at(-1)).toMatchObject({
      oldValues: { isActive: false },
      newValues: { isActive: true },
    });
  });

  it('answers a unit of another business as missing', async () => {
    const { service, session, otherSession } = build();
    const foreign = await service.create(otherSession, { name: 'Caja', symbol: 'cj' });

    await expect(
      service.update(session, foreign.id, { name: 'X', symbol: 'x' }),
    ).rejects.toBeInstanceOf(UnknownUnitError);
    await expect(service.listConversions(session, foreign.id)).rejects.toBeInstanceOf(
      UnknownUnitError,
    );
  });
});

describe('conversions (S9)', () => {
  it('adds a conversion with an exact decimal factor and audits both unit ids', async () => {
    const { service, session, store, fixture, clock } = build();
    const caja = await service.create(session, { name: 'Caja', symbol: 'cj' });
    const unidad = await service.create(session, { name: 'Unidad', symbol: 'u' });

    const conversion = await service.addConversion(session, caja.id, {
      fromUnitId: caja.id,
      toUnitId: unidad.id,
      factor: '12',
    });

    expect(conversion).toMatchObject({
      fromUnitId: caja.id,
      toUnitId: unidad.id,
      factor: '12',
    });
    expect(store.audit.at(-1)).toEqual({
      businessId: fixture.businessId,
      event: 'unit_conversion_created',
      actorUserId: fixture.owner.id,
      targetKind: 'unit_conversion',
      targetId: conversion.id,
      oldValues: null,
      newValues: { fromUnitId: caja.id, toUnitId: unidad.id, factor: '12' },
      occurredAt: clock.now(),
    });
  });

  it('refuses a factor that is not greater than zero, writing nothing', async () => {
    const { service, session, store } = build();
    const caja = await service.create(session, { name: 'Caja', symbol: 'cj' });
    const unidad = await service.create(session, { name: 'Unidad', symbol: 'u' });
    const conversionsBefore = store.conversions.length;

    await expect(
      service.addConversion(session, caja.id, {
        fromUnitId: caja.id,
        toUnitId: unidad.id,
        factor: '0',
      }),
    ).rejects.toBeInstanceOf(CatalogValidationError);

    expect(store.conversions).toHaveLength(conversionsBefore);
  });

  it('refuses a destination unit of another business and the same unit twice', async () => {
    const { service, session, otherSession } = build();
    const caja = await service.create(session, { name: 'Caja', symbol: 'cj' });
    const foreign = await service.create(otherSession, { name: 'Unidad', symbol: 'u' });

    await expect(
      service.addConversion(session, caja.id, {
        fromUnitId: caja.id,
        toUnitId: foreign.id,
        factor: '12',
      }),
    ).rejects.toBeInstanceOf(UnknownUnitError);
    await expect(
      service.addConversion(session, caja.id, {
        fromUnitId: caja.id,
        toUnitId: caja.id,
        factor: '12',
      }),
    ).rejects.toThrow(CATALOG_VALIDATION_MESSAGES.conversionSameUnit);
  });

  it('refuses an origin that disagrees with the path, and a repeated pair', async () => {
    const { service, session } = build();
    const caja = await service.create(session, { name: 'Caja', symbol: 'cj' });
    const unidad = await service.create(session, { name: 'Unidad', symbol: 'u' });
    const otra = await service.create(session, { name: 'Otra', symbol: 'o' });

    await expect(
      service.addConversion(session, caja.id, {
        fromUnitId: unidad.id,
        toUnitId: caja.id,
        factor: '2',
      }),
    ).rejects.toThrow(CATALOG_ERROR_MESSAGES.validation);

    await service.addConversion(session, caja.id, {
      fromUnitId: caja.id,
      toUnitId: unidad.id,
      factor: '12',
    });
    await expect(
      service.addConversion(session, caja.id, {
        fromUnitId: caja.id,
        toUnitId: unidad.id,
        factor: '10',
      }),
    ).rejects.toBeInstanceOf(DuplicateUnitConversionError);
    expect(otra.id).not.toBe(unidad.id);
  });

  it('changes the factor while nothing uses the pair, auditing the old and the new one', async () => {
    const { service, session, store } = build();
    const caja = await service.create(session, { name: 'Caja', symbol: 'cj' });
    const unidad = await service.create(session, { name: 'Unidad', symbol: 'u' });
    const conversion = await service.addConversion(session, caja.id, {
      fromUnitId: caja.id,
      toUnitId: unidad.id,
      factor: '12',
    });

    const updated = await service.updateConversion(session, caja.id, conversion.id, {
      factor: '10.5',
    });

    expect(updated.factor).toBe('10.5');
    // The closed set of S12 has no `unit_conversion_updated`; the row keeps both
    // factors under the creation event, which is what tells the change apart.
    expect(store.audit.at(-1)).toMatchObject({
      event: 'unit_conversion_created',
      targetId: conversion.id,
      oldValues: { factor: '12' },
      newValues: { factor: '10.5' },
    });

    const auditBefore = store.audit.length;
    await service.updateConversion(session, caja.id, conversion.id, { factor: '10.5' });
    expect(store.audit).toHaveLength(auditBefore);
  });

  it('treats the stored factor repeated as no change, even when the column pads it', async () => {
    const { service, session, store, products } = build();
    const caja = await service.create(session, { name: 'Caja', symbol: 'cj' });
    const unidad = await service.create(session, { name: 'Unidad', symbol: 'u' });
    const conversion = await service.addConversion(session, caja.id, {
      fromUnitId: caja.id,
      toUnitId: unidad.id,
      factor: '12',
    });
    await products.create({
      businessId: session.businessId,
      sku: 'REF-1',
      name: 'Arroz',
      categoryId: null,
      baseUnitId: unidad.id,
      type: 'stockable',
      soldByWeight: false,
    });
    // `numeric(18,8)` comes back padded as `12.00000000`; the request carries the
    // plain `12`. The two are the same exact decimal, so this is not a change.
    store.conversions = store.conversions.map((row) =>
      row.id === conversion.id ? { ...row, factor: '12.00000000' } : row,
    );
    const auditBefore = store.audit.length;

    const repeated = await service.updateConversion(session, caja.id, conversion.id, {
      factor: '12',
    });

    expect(repeated.factor).toBe('12');
    expect(store.conversions[0]?.factor).toBe('12.00000000');
    expect(store.audit).toHaveLength(auditBefore);
  });

  it('refuses to change a factor a product already uses, leaving it as it was', async () => {
    const { service, session, store, products } = build();
    const caja = await service.create(session, { name: 'Caja', symbol: 'cj' });
    const unidad = await service.create(session, { name: 'Unidad', symbol: 'u' });
    const conversion = await service.addConversion(session, caja.id, {
      fromUnitId: caja.id,
      toUnitId: unidad.id,
      factor: '12',
    });
    await products.create({
      businessId: session.businessId,
      sku: 'REF-1',
      name: 'Arroz',
      categoryId: null,
      baseUnitId: unidad.id,
      type: 'stockable',
      soldByWeight: false,
    });

    await expect(
      service.updateConversion(session, caja.id, conversion.id, { factor: '10' }),
    ).rejects.toBeInstanceOf(UnitConversionInUseError);

    expect(store.conversions[0]?.factor).toBe('12');
  });

  it('refuses to change a factor a barcode already stands for', async () => {
    const { service, session, store, products, barcodes } = build();
    const caja = await service.create(session, { name: 'Caja', symbol: 'cj' });
    const unidad = await service.create(session, { name: 'Unidad', symbol: 'u' });
    const conversion = await service.addConversion(session, caja.id, {
      fromUnitId: caja.id,
      toUnitId: unidad.id,
      factor: '12',
    });
    const created = await products.create({
      businessId: session.businessId,
      sku: 'REF-1',
      name: 'Arroz',
      categoryId: null,
      baseUnitId: unidad.id,
      type: 'stockable',
      soldByWeight: false,
    });
    await barcodes.create({
      businessId: session.businessId,
      productId: created.product.id,
      code: '7501234567890',
      variantId: null,
      unitId: caja.id,
    });

    await expect(
      service.updateConversion(session, caja.id, conversion.id, { factor: '10' }),
    ).rejects.toBeInstanceOf(UnitConversionInUseError);
    expect(store.conversions[0]?.factor).toBe('12');
  });

  it('answers a conversion of another business or of another unit as missing', async () => {
    const { service, session, otherSession } = build();
    const caja = await service.create(session, { name: 'Caja', symbol: 'cj' });
    const unidad = await service.create(session, { name: 'Unidad', symbol: 'u' });
    const otra = await service.create(session, { name: 'Otra', symbol: 'o' });
    const conversion = await service.addConversion(session, caja.id, {
      fromUnitId: caja.id,
      toUnitId: unidad.id,
      factor: '12',
    });
    const foreignCaja = await service.create(otherSession, { name: 'Caja', symbol: 'cj' });
    const foreignUnidad = await service.create(otherSession, { name: 'Unidad', symbol: 'u' });
    const foreign = await service.addConversion(otherSession, foreignCaja.id, {
      fromUnitId: foreignCaja.id,
      toUnitId: foreignUnidad.id,
      factor: '12',
    });

    await expect(
      service.updateConversion(session, otra.id, conversion.id, { factor: '2' }),
    ).rejects.toBeInstanceOf(UnknownConversionError);
    await expect(
      service.updateConversion(session, foreignCaja.id, foreign.id, { factor: '2' }),
    ).rejects.toBeInstanceOf(UnknownConversionError);
  });

  it('lists the conversions of a unit and lets every role read them', async () => {
    const { service, session, fixture } = build();
    const caja = await service.create(session, { name: 'Caja', symbol: 'cj' });
    const unidad = await service.create(session, { name: 'Unidad', symbol: 'u' });
    await service.addConversion(session, caja.id, {
      fromUnitId: caja.id,
      toUnitId: unidad.id,
      factor: '12',
    });

    fixture.setRole(fixture.owner.id, 'warehouse');
    await expect(service.listConversions(session, caja.id)).resolves.toMatchObject([
      { fromUnitId: caja.id, toUnitId: unidad.id, factor: '12' },
    ]);
  });

  it('refuses every write to a role without manageCatalog', async () => {
    const { service, session, store, fixture } = build();
    fixture.setRole(fixture.owner.id, 'cashier');

    await expect(service.create(session, { name: 'Caja', symbol: 'cj' })).rejects.toBeInstanceOf(
      CatalogForbiddenError,
    );
    expect(store.units).toEqual([]);
    expect(store.audit).toEqual([]);
  });

  it('exports the token the module wires the service with', () => {
    expect(typeof UNIT_SERVICE).toBe('symbol');
  });
});
