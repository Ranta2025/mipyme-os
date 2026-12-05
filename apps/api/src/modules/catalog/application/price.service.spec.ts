import { describe, expect, it } from 'vitest';
import { CATALOG_ERROR_MESSAGES, PRICE_ERROR_MESSAGES } from '@mipyme-os/contracts';
import {
  CatalogForbiddenError,
  UnknownProductError,
  UnknownUnitError,
  UnknownVariantError,
} from '../domain/catalog-errors';
import {
  OverlappingPriceError,
  PastPriceCannotChangeError,
  PriceEndBeforeStartError,
  PriceEndInThePastError,
  PriceStartsInThePastError,
  PriceUnitNotConvertibleError,
  PriceVariantForeignError,
  PriceVariantNotAllowedError,
  UnknownPriceError,
  UnknownPriceListError,
} from '../domain/price-errors';
import { PriceService } from './price.service';
import {
  actorFixture,
  FakeCatalogActorRepository,
  FakeCatalogAuditRepository,
  FakeClock,
  FakePriceListRepository,
  FakePriceRepository,
  FakeProductRepository,
  FakeUnitOfWork,
  FakeUnitRepository,
  FakeVariantRepository,
} from '../testing/catalog-fakes.test-support';

/**
 * Prices of one list (S15, S36, S37).
 *
 * The rules proven here are the use case's: a new price closes the open one of the
 * same key at its start, repeating the current amount is a no-op without an audit
 * row, a price never starts in the past, the unit has to reach the base unit, the
 * variant rules of the product hold, and every refusal leaves the stored rows and
 * the trail untouched (the fake unit of work rolls the unit back like the real
 * one).
 *
 * The instants are fixed by `FakeClock` (`2026-12-03T10:00:00Z`), so a "future"
 * start is always in the future and a "past" one always behind the clock.
 */
const NOW = '2026-12-03T10:00:00.000Z';
const LATER = '2026-12-04T10:00:00.000Z';
const LATER_STILL = '2026-12-05T10:00:00.000Z';
const PAST = '2026-12-01T10:00:00.000Z';

function build() {
  const fixture = actorFixture();
  const store = fixture.store;
  const unitOfWork = new FakeUnitOfWork(store);
  const clock = new FakeClock(new Date(NOW));
  const unitsRepository = new FakeUnitRepository(store);
  const products = new FakeProductRepository(store);
  const variants = new FakeVariantRepository(store);
  const priceLists = new FakePriceListRepository(store);
  const prices = new FakePriceRepository(store);
  const service = new PriceService({
    unitOfWork,
    actors: new FakeCatalogActorRepository(store),
    priceLists,
    prices,
    products,
    variants,
    units: unitsRepository,
    audit: new FakeCatalogAuditRepository(store),
    clock,
  });

  return {
    fixture,
    store,
    units: unitsRepository,
    products,
    variants,
    priceLists,
    prices,
    service,
    clock,
    session: { userId: fixture.owner.id, businessId: fixture.owner.businessId },
  };
}

/** A business with a list, a unit, a box, and a product counted in the unit. */
async function withCatalog(options: { readonly withVariant?: boolean } = {}) {
  const harness = build();
  const businessId = harness.fixture.businessId;
  const unidad = await harness.units.create({ businessId, name: 'Unidad', symbol: 'u' });
  const caja = await harness.units.create({ businessId, name: 'Caja', symbol: 'cj' });
  const libra = await harness.units.create({ businessId, name: 'Libra', symbol: 'lb' });
  await harness.units.createConversion({
    businessId,
    fromUnitId: caja.id,
    toUnitId: unidad.id,
    factor: '12',
  });
  const list = await harness.priceLists.create({
    businessId,
    name: 'Minorista',
    isDefault: true,
  });
  const other = await harness.priceLists.create({
    businessId,
    name: 'Mayorista',
    isDefault: false,
  });
  const product = await harness.products.create({
    businessId,
    sku: 'CAM-001',
    name: 'Camisa',
    categoryId: null,
    baseUnitId: unidad.id,
    type: 'stockable',
    soldByWeight: false,
  });
  let variantId: string | null = null;
  if (options.withVariant === true) {
    const variant = await harness.variants.create({
      businessId,
      productId: product.product.id,
      sku: 'CAM-M',
      name: 'M',
      attributes: { Talla: 'M' },
      attributesKey: 'talla:m',
    });
    variantId = variant.id;
  }
  return {
    ...harness,
    unidad,
    caja,
    libra,
    list,
    other,
    productId: product.product.id,
    variantId,
  };
}

function keyOf(listId: string, productId: string, unitId: string, variantId: string | null = null) {
  return {
    priceListId: listId,
    productId,
    variantId,
    unitId,
    currency: 'CUP',
  };
}

describe('setting a price (S36, S37)', () => {
  it('stores the first price of a key and audits its amount and currency', async () => {
    const harness = await withCatalog();
    const { service, session, store, list, productId, unidad } = harness;

    const price = await service.set(session, {
      ...keyOf(list.id, productId, unidad.id),
      amount: '19.99000000',
      validFrom: LATER,
      validTo: null,
    });

    expect(price).toMatchObject({
      priceListId: list.id,
      productId,
      variantId: null,
      unitId: unidad.id,
      currency: 'CUP',
      amount: '19.99000000',
      validFrom: LATER,
      validTo: null,
    });
    expect(store.prices).toHaveLength(1);
    expect(store.audit).toContainEqual({
      businessId: session.businessId,
      event: 'price_set',
      actorUserId: session.userId,
      targetKind: 'price',
      targetId: price.id,
      oldValues: null,
      newValues: { amount: '19.99000000', currency: 'CUP', validFrom: LATER },
      occurredAt: new Date(NOW),
    });
  });

  it('accepts a box price, a unit with a conversion to the base unit', async () => {
    const harness = await withCatalog();
    const { service, session, list, productId, caja } = harness;

    const price = await service.set(session, {
      ...keyOf(list.id, productId, caja.id),
      amount: '239.88000000',
      validFrom: LATER,
      validTo: null,
    });
    expect(price.unitId).toBe(caja.id);
  });

  it('closes the open price at the new start and inserts the new one', async () => {
    const harness = await withCatalog();
    const { service, session, store, list, productId, unidad } = harness;

    const first = await service.set(session, {
      ...keyOf(list.id, productId, unidad.id),
      amount: '19.99000000',
      validFrom: LATER,
      validTo: null,
    });
    const second = await service.set(session, {
      ...keyOf(list.id, productId, unidad.id),
      amount: '24.50000000',
      validFrom: LATER_STILL,
      validTo: null,
    });

    expect(store.prices).toContainEqual(
      expect.objectContaining({
        id: first.id,
        amount: '19.99000000',
        validTo: new Date(LATER_STILL),
      }),
    );
    expect(second).toMatchObject({ amount: '24.50000000', validFrom: LATER_STILL, validTo: null });
    expect(store.prices).toHaveLength(2);
    expect(store.audit).toContainEqual({
      businessId: session.businessId,
      event: 'price_set',
      actorUserId: session.userId,
      targetKind: 'price',
      targetId: second.id,
      oldValues: { amount: '19.99000000', currency: 'CUP' },
      newValues: { amount: '24.50000000', currency: 'CUP', validFrom: LATER_STILL },
      occurredAt: new Date(NOW),
    });
  });

  it('treats a repeated amount as a no-op, padded decimals included', async () => {
    const harness = await withCatalog();
    const { service, session, store, list, productId, unidad, clock } = harness;

    // The price is already in force: it starts at the clock, so a later request
    // that says "from now" repeats the amount the key holds.
    const first = await service.set(session, {
      ...keyOf(list.id, productId, unidad.id),
      amount: '10.00000000',
      validFrom: NOW,
      validTo: null,
    });
    clock.advance(60 * 60 * 1000);
    const before = store.snapshot();

    // S37: an open-ended request that starts now describes the price already
    // stored, so it writes nothing and leaves no trail row.
    const fromNow = await service.set(session, {
      ...keyOf(list.id, productId, unidad.id),
      amount: '10',
      validFrom: '2026-12-03T11:00:00.000Z',
      validTo: null,
    });
    expect(fromNow.id).toBe(first.id);
    expect(store.prices).toEqual(before.prices);
    expect(store.audit).toEqual(before.audit);
  });

  it('treats the stored start of a scheduled price as the repeat of that row (S37)', async () => {
    const harness = await withCatalog();
    const { service, session, store, list, productId, unidad } = harness;

    const first = await service.set(session, {
      ...keyOf(list.id, productId, unidad.id),
      amount: '10.00000000',
      validFrom: LATER,
      validTo: null,
    });
    const before = store.snapshot();

    // Sending the same scheduled creation twice answers the price that exists
    // instead of refusing the second one.
    const scheduled = await service.set(session, {
      ...keyOf(list.id, productId, unidad.id),
      amount: '10',
      validFrom: LATER,
      validTo: null,
    });
    expect(scheduled.id).toBe(first.id);
    expect(store.prices).toEqual(before.prices);
    expect(store.audit).toEqual(before.audit);
  });

  it('closes the open price and stores the bounded one when the amount repeats (S37)', async () => {
    const harness = await withCatalog();
    const { service, session, store, list, productId, unidad } = harness;
    const end = '2026-12-06T10:00:00.000Z';

    const first = await service.set(session, {
      ...keyOf(list.id, productId, unidad.id),
      amount: '10.00000000',
      validFrom: LATER,
      validTo: null,
    });

    // The amount does not change but the request schedules an end: the argument is
    // stored, never dropped by the no-op of a repeated amount.
    const bounded = await service.set(session, {
      ...keyOf(list.id, productId, unidad.id),
      amount: '10',
      validFrom: LATER_STILL,
      validTo: end,
    });

    expect(bounded).toMatchObject({
      amount: '10.00000000',
      validFrom: LATER_STILL,
      validTo: end,
    });
    expect(store.prices).toContainEqual(
      expect.objectContaining({
        id: first.id,
        amount: '10.00000000',
        validTo: new Date(LATER_STILL),
      }),
    );
    expect(store.prices).toHaveLength(2);
    expect(store.audit).toContainEqual({
      businessId: session.businessId,
      event: 'price_set',
      actorUserId: session.userId,
      targetKind: 'price',
      targetId: bounded.id,
      oldValues: { amount: '10.00000000', currency: 'CUP' },
      newValues: { amount: '10.00000000', currency: 'CUP', validFrom: LATER_STILL },
      occurredAt: new Date(NOW),
    });
  });

  it('moves the start of a repeated amount when the request starts later (S37)', async () => {
    const harness = await withCatalog();
    const { service, session, store, list, productId, unidad } = harness;

    const first = await service.set(session, {
      ...keyOf(list.id, productId, unidad.id),
      amount: '10.00000000',
      validFrom: LATER,
      validTo: null,
    });

    const moved = await service.set(session, {
      ...keyOf(list.id, productId, unidad.id),
      amount: '10',
      validFrom: LATER_STILL,
      validTo: null,
    });

    expect(moved).toMatchObject({ amount: '10.00000000', validFrom: LATER_STILL, validTo: null });
    expect(moved.id).not.toBe(first.id);
    expect(store.prices).toContainEqual(
      expect.objectContaining({
        id: first.id,
        amount: '10.00000000',
        validTo: new Date(LATER_STILL),
      }),
    );
    expect(store.prices).toHaveLength(2);
  });

  it('refuses a start earlier than the open price instead of inverting its range (S37)', async () => {
    const harness = await withCatalog();
    const { service, session, store, list, productId, unidad } = harness;

    await service.set(session, {
      ...keyOf(list.id, productId, unidad.id),
      amount: '10.00000000',
      validFrom: LATER_STILL,
      validTo: null,
    });
    const before = store.snapshot();

    // A scheduled open price can only be followed by a price that starts after it:
    // closing it at an earlier instant would invert its range.
    await expect(
      service.set(session, {
        ...keyOf(list.id, productId, unidad.id),
        amount: '10',
        validFrom: LATER,
        validTo: null,
      }),
    ).rejects.toBeInstanceOf(PriceEndBeforeStartError);
    await expect(
      service.set(session, {
        ...keyOf(list.id, productId, unidad.id),
        amount: '24.50',
        validFrom: LATER,
        validTo: null,
      }),
    ).rejects.toThrow(PRICE_ERROR_MESSAGES.priceEndBeforeStart);
    expect(store.prices).toEqual(before.prices);
    expect(store.audit).toEqual(before.audit);
  });

  it('refuses a from-now request with the amount of a price that has not started (S37)', async () => {
    const harness = await withCatalog();
    const { service, session, store, list, productId, unidad } = harness;

    // The price in force is closed at a future instant and the scheduled one
    // starts there. Asking for its amount "from now" would need it to start
    // earlier than it does, so the request is refused: answering the future row
    // would silently ignore the requested start and leave the current price in
    // force until that instant.
    await service.set(session, {
      ...keyOf(list.id, productId, unidad.id),
      amount: '5',
      validFrom: NOW,
      validTo: null,
    });
    await service.set(session, {
      ...keyOf(list.id, productId, unidad.id),
      amount: '10',
      validFrom: LATER,
      validTo: null,
    });
    const before = store.snapshot();

    await expect(
      service.set(session, {
        ...keyOf(list.id, productId, unidad.id),
        amount: '10',
        validFrom: NOW,
        validTo: null,
      }),
    ).rejects.toBeInstanceOf(PriceEndBeforeStartError);
    await expect(
      service.set(session, {
        ...keyOf(list.id, productId, unidad.id),
        amount: '10',
        validFrom: NOW,
        validTo: null,
      }),
    ).rejects.toThrow(PRICE_ERROR_MESSAGES.priceEndBeforeStart);
    expect(store.prices).toEqual(before.prices);
    expect(store.audit).toEqual(before.audit);
  });

  it('refuses a start in the past and stores nothing', async () => {
    const harness = await withCatalog();
    const { service, session, store, list, productId, unidad } = harness;
    const before = store.snapshot();

    await expect(
      service.set(session, {
        ...keyOf(list.id, productId, unidad.id),
        amount: '19.99000000',
        validFrom: PAST,
        validTo: null,
      }),
    ).rejects.toBeInstanceOf(PriceStartsInThePastError);
    expect(store.prices).toEqual(before.prices);
    expect(store.audit).toEqual(before.audit);
    expect(PRICE_ERROR_MESSAGES.priceStartsInThePast).toMatch(/pasado/u);
  });

  it('refuses an end in the past and an end before the start', async () => {
    const harness = await withCatalog();
    const { service, session, store, list, productId, unidad } = harness;
    const before = store.snapshot();

    await expect(
      service.set(session, {
        ...keyOf(list.id, productId, unidad.id),
        amount: '19.99000000',
        validFrom: LATER,
        validTo: PAST,
      }),
    ).rejects.toBeInstanceOf(PriceEndInThePastError);
    await expect(
      service.set(session, {
        ...keyOf(list.id, productId, unidad.id),
        amount: '19.99000000',
        validFrom: LATER_STILL,
        validTo: LATER,
      }),
    ).rejects.toBeInstanceOf(PriceEndBeforeStartError);
    expect(store.prices).toEqual(before.prices);
    expect(store.audit).toEqual(before.audit);
  });

  it('refuses an amount that is not an exact decimal of the scale, or a negative one', async () => {
    const harness = await withCatalog();
    const { service, session, store, list, productId, unidad } = harness;
    const before = store.snapshot();

    for (const amount of ['19.990000001', '-1', 'no-es-un-importe', 19.99 as unknown as string]) {
      await expect(
        service.set(session, {
          ...keyOf(list.id, productId, unidad.id),
          amount,
          validFrom: LATER,
          validTo: null,
        }),
        String(amount),
      ).rejects.toThrow(/importe/u);
    }
    expect(store.prices).toEqual(before.prices);
    expect(store.audit).toEqual(before.audit);
  });

  it('refuses a currency outside the kernel set', async () => {
    const harness = await withCatalog();
    const { service, session, store, list, productId, unidad } = harness;
    const before = store.snapshot();

    await expect(
      service.set(session, {
        ...keyOf(list.id, productId, unidad.id),
        currency: 'BTC',
        amount: '19.99000000',
        validFrom: LATER,
        validTo: null,
      }),
    ).rejects.toThrow(/moneda/u);
    expect(store.prices).toEqual(before.prices);
    expect(store.audit).toEqual(before.audit);
  });

  it('refuses a unit with no conversion to the base unit', async () => {
    const harness = await withCatalog();
    const { service, session, store, list, productId, libra } = harness;
    const before = store.snapshot();

    await expect(
      service.set(session, {
        ...keyOf(list.id, productId, libra.id),
        amount: '19.99000000',
        validFrom: LATER,
        validTo: null,
      }),
    ).rejects.toBeInstanceOf(PriceUnitNotConvertibleError);
    expect(store.prices).toEqual(before.prices);
    expect(store.audit).toEqual(before.audit);
    expect(PRICE_ERROR_MESSAGES.priceUnitNotConvertible).toMatch(/unidad base/u);
  });

  it('answers an unknown list, product, variant or unit of the business as unknown', async () => {
    const harness = await withCatalog();
    const { service, session, store, list, productId, unidad } = harness;
    const before = store.snapshot();
    const missing = '00000000-0000-4000-8000-000000000000';

    await expect(
      service.set(session, {
        ...keyOf(missing, productId, unidad.id),
        amount: '1',
        validFrom: LATER,
        validTo: null,
      }),
    ).rejects.toBeInstanceOf(UnknownPriceListError);
    await expect(
      service.set(session, {
        ...keyOf(list.id, missing, unidad.id),
        amount: '1',
        validFrom: LATER,
        validTo: null,
      }),
    ).rejects.toBeInstanceOf(UnknownProductError);
    await expect(
      service.set(session, {
        ...keyOf(list.id, productId, missing),
        amount: '1',
        validFrom: LATER,
        validTo: null,
      }),
    ).rejects.toBeInstanceOf(UnknownUnitError);
    await expect(
      service.set(session, {
        ...keyOf(list.id, productId, unidad.id, missing),
        amount: '1',
        validFrom: LATER,
        validTo: null,
      }),
    ).rejects.toBeInstanceOf(UnknownVariantError);
    expect(store.prices).toEqual(before.prices);
    expect(store.audit).toEqual(before.audit);
    expect(CATALOG_ERROR_MESSAGES.unknownProduct).toMatch(/producto/u);
  });
});

describe('the variant rules of a price (S36)', () => {
  it('refuses a variant on a product without variants', async () => {
    const harness = await withCatalog();
    const { service, session, store, list, productId, unidad, variantId } = harness;
    const otherProduct = await harness.products.create({
      businessId: harness.fixture.businessId,
      sku: 'GORRA-001',
      name: 'Gorra',
      categoryId: null,
      baseUnitId: unidad.id,
      type: 'stockable',
      soldByWeight: false,
    });
    const foreignVariant = await harness.variants.create({
      businessId: harness.fixture.businessId,
      productId: otherProduct.product.id,
      sku: 'GORRA-M',
      name: 'M',
      attributes: { Talla: 'M' },
      attributesKey: 'talla:m',
    });
    const before = store.snapshot();

    await expect(
      service.set(session, {
        ...keyOf(list.id, productId, unidad.id, foreignVariant.id),
        amount: '1',
        validFrom: LATER,
        validTo: null,
      }),
    ).rejects.toBeInstanceOf(PriceVariantNotAllowedError);
    expect(variantId).toBeNull();
    expect(store.prices).toEqual(before.prices);
  });

  it('stores a variant price next to a product-level price of the same product', async () => {
    const harness = await withCatalog({ withVariant: true });
    const { service, session, store, list, productId, unidad, variantId } = harness;

    const productLevel = await service.set(session, {
      ...keyOf(list.id, productId, unidad.id),
      amount: '19.99000000',
      validFrom: LATER,
      validTo: null,
    });
    const variantLevel = await service.set(session, {
      ...keyOf(list.id, productId, unidad.id, variantId),
      amount: '21.99000000',
      validFrom: LATER,
      validTo: null,
    });

    expect(productLevel.variantId).toBeNull();
    expect(variantLevel.variantId).toBe(variantId);
    expect(store.prices).toHaveLength(2);
  });

  it('refuses a variant of another product', async () => {
    const harness = await withCatalog({ withVariant: true });
    const { service, session, store, list, productId, unidad } = harness;
    const otherProduct = await harness.products.create({
      businessId: harness.fixture.businessId,
      sku: 'GORRA-001',
      name: 'Gorra',
      categoryId: null,
      baseUnitId: unidad.id,
      type: 'stockable',
      soldByWeight: false,
    });
    const foreignVariant = await harness.variants.create({
      businessId: harness.fixture.businessId,
      productId: otherProduct.product.id,
      sku: 'GORRA-M',
      name: 'M',
      attributes: { Talla: 'M' },
      attributesKey: 'talla:m',
    });
    const before = store.snapshot();

    await expect(
      service.set(session, {
        ...keyOf(list.id, productId, unidad.id, foreignVariant.id),
        amount: '1',
        validFrom: LATER,
        validTo: null,
      }),
    ).rejects.toBeInstanceOf(PriceVariantForeignError);
    expect(store.prices).toEqual(before.prices);
    expect(store.audit).toEqual(before.audit);
    expect(PRICE_ERROR_MESSAGES.priceVariantForeign).toMatch(/variante/u);
  });
});

describe('overlapping prices (S36)', () => {
  it('refuses a range that overlaps a closed one, storing nothing', async () => {
    const harness = await withCatalog();
    const { service, session, store, list, productId, unidad } = harness;

    await service.set(session, {
      ...keyOf(list.id, productId, unidad.id),
      amount: '19.99000000',
      validFrom: LATER,
      validTo: LATER_STILL,
    });

    await expect(
      service.set(session, {
        ...keyOf(list.id, productId, unidad.id),
        amount: '21.99000000',
        validFrom: LATER_STILL,
        validTo: '2026-12-06T10:00:00.000Z',
      }),
    ).resolves.toMatchObject({ amount: '21.99000000' });

    await expect(
      service.set(session, {
        ...keyOf(list.id, productId, unidad.id),
        amount: '30.00',
        validFrom: '2026-12-04T12:00:00.000Z',
        validTo: null,
      }),
    ).rejects.toBeInstanceOf(OverlappingPriceError);
    expect(store.prices).toHaveLength(2);
    expect(store.audit.filter((entry) => entry.event === 'price_set')).toHaveLength(2);
  });
});

describe('ending a price (S37)', () => {
  it('writes the end, audits it and leaves the amount untouched', async () => {
    const harness = await withCatalog();
    const { service, session, store, list, productId, unidad } = harness;
    const price = await service.set(session, {
      ...keyOf(list.id, productId, unidad.id),
      amount: '19.99000000',
      validFrom: NOW,
      validTo: null,
    });

    const ended = await service.end(session, price.id, { validTo: LATER });
    expect(ended).toMatchObject({ id: price.id, amount: '19.99000000', validTo: LATER });
    expect(store.prices).toContainEqual(
      expect.objectContaining({ id: price.id, amount: '19.99000000', validFrom: new Date(NOW) }),
    );
    expect(store.audit).toContainEqual({
      businessId: session.businessId,
      event: 'price_ended',
      actorUserId: session.userId,
      targetKind: 'price',
      targetId: price.id,
      oldValues: { amount: '19.99000000', currency: 'CUP', validTo: null },
      newValues: { amount: '19.99000000', currency: 'CUP', validTo: LATER },
      occurredAt: new Date(NOW),
    });
  });

  it('refuses ending a closed price, ending in the past and ending before the start', async () => {
    const harness = await withCatalog();
    const { service, session, store, list, productId, unidad } = harness;
    const price = await service.set(session, {
      ...keyOf(list.id, productId, unidad.id),
      amount: '19.99000000',
      validFrom: LATER,
      validTo: null,
    });
    const before = store.snapshot();

    await expect(service.end(session, price.id, { validTo: PAST })).rejects.toBeInstanceOf(
      PriceEndInThePastError,
    );
    await expect(
      service.end(session, price.id, { validTo: '2026-12-04T09:00:00.000Z' }),
    ).rejects.toBeInstanceOf(PriceEndBeforeStartError);
    expect(store.prices).toEqual(before.prices);
    expect(store.audit).toEqual(before.audit);

    await service.end(session, price.id, { validTo: LATER_STILL });
    await expect(
      service.end(session, price.id, { validTo: '2026-12-06T10:00:00.000Z' }),
    ).rejects.toBeInstanceOf(PastPriceCannotChangeError);
  });

  it('answers an unknown price as unknown', async () => {
    const harness = await withCatalog();
    const { service, session, store } = harness;
    const before = store.snapshot();

    await expect(
      service.end(session, '00000000-0000-4000-8000-000000000000', { validTo: LATER }),
    ).rejects.toBeInstanceOf(UnknownPriceError);
    expect(store.prices).toEqual(before.prices);
    expect(store.audit).toEqual(before.audit);
  });
});

describe('reading prices (S36, S37)', () => {
  it('lists the prices of one list with the filters and reads one by id', async () => {
    const harness = await withCatalog({ withVariant: true });
    const { service, session, list, other, productId, unidad, variantId } = harness;

    const productLevel = await service.set(session, {
      ...keyOf(list.id, productId, unidad.id),
      amount: '19.99000000',
      validFrom: LATER,
      validTo: null,
    });
    const variantLevel = await service.set(session, {
      ...keyOf(list.id, productId, unidad.id, variantId),
      amount: '21.99000000',
      validFrom: LATER,
      validTo: null,
    });
    await service.set(session, {
      ...keyOf(other.id, productId, unidad.id),
      amount: '17.99',
      validFrom: LATER,
      validTo: null,
    });

    const all = await service.list(session, { priceListId: list.id, limit: 50 });
    expect(all.map((price) => price.id).sort()).toEqual([productLevel.id, variantLevel.id].sort());

    const ofVariant = await service.list(session, {
      priceListId: list.id,
      productId,
      ...(variantId === null ? {} : { variantId }),
      limit: 50,
    });
    expect(ofVariant.map((price) => price.id)).toEqual([variantLevel.id]);

    const atPast = await service.list(session, {
      priceListId: list.id,
      productId,
      at: new Date(NOW),
      limit: 50,
    });
    expect(atPast).toEqual([]);

    expect(await service.get(session, variantLevel.id)).toEqual(variantLevel);
    await expect(
      service.list(session, { priceListId: MISSING_ID, limit: 50 }),
    ).rejects.toBeInstanceOf(UnknownPriceListError);
    await expect(service.get(session, MISSING_ID)).rejects.toBeInstanceOf(UnknownPriceError);
  });

  it('is refused to a role without managePrices on the writes only (S39)', async () => {
    const harness = await withCatalog();
    const { service, session, store, list, productId, unidad } = harness;
    const price = await service.set(session, {
      ...keyOf(list.id, productId, unidad.id),
      amount: '19.99000000',
      validFrom: LATER,
      validTo: null,
    });
    harness.fixture.setRole(harness.fixture.owner.id, 'admin');
    const before = store.snapshot();

    expect(await service.get(session, price.id)).toEqual(price);
    expect(await service.list(session, { priceListId: list.id, limit: 50 })).toEqual([price]);
    await expect(
      service.set(session, {
        ...keyOf(list.id, productId, unidad.id),
        amount: '29.99',
        validFrom: LATER_STILL,
        validTo: null,
      }),
    ).rejects.toBeInstanceOf(CatalogForbiddenError);
    await expect(service.end(session, price.id, { validTo: LATER_STILL })).rejects.toBeInstanceOf(
      CatalogForbiddenError,
    );
    expect(store.prices).toEqual(before.prices);
    expect(store.audit).toEqual(before.audit);
  });
});

const MISSING_ID = '00000000-0000-4000-8000-000000000000';
