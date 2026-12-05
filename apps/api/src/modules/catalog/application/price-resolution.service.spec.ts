import { describe, expect, it } from 'vitest';
import { PriceResolutionService } from './price-resolution.service';
import {
  actorFixture,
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
 * The resolution of a sale's price (S38).
 *
 * The order the domain function fixes is proven here over the use case: the
 * variant price wins over the product-level one, the product-level one answers
 * when the variant has none, and an inactive list, product or variant resolves to
 * nothing. The instant is half-open, so a price that ended exactly at `at` no
 * longer applies.
 */
const NOW = '2026-12-03T10:00:00.000Z';
const LATER = '2026-12-04T10:00:00.000Z';
const PAST = '2026-12-01T10:00:00.000Z';

function build() {
  const fixture = actorFixture();
  const store = fixture.store;
  const priceLists = new FakePriceListRepository(store);
  const unitOfWork = new FakeUnitOfWork(store);
  const service = new PriceResolutionService({
    unitOfWork,
    priceLists,
    prices: new FakePriceRepository(store),
    products: new FakeProductRepository(store),
    variants: new FakeVariantRepository(store),
    clock: new FakeClock(new Date(NOW)),
  });
  return { fixture, store, unitOfWork, priceLists, service };
}

async function withProduct(options: { readonly withVariant?: boolean } = {}) {
  const harness = build();
  const businessId = harness.fixture.businessId;
  const units = new FakeUnitRepository(harness.store);
  const products = new FakeProductRepository(harness.store);
  const variants = new FakeVariantRepository(harness.store);
  const unidad = await units.create({ businessId, name: 'Unidad', symbol: 'u' });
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
  const product = await products.create({
    businessId,
    sku: 'CAM-001',
    name: 'Camisa',
    categoryId: null,
    baseUnitId: unidad.id,
    type: 'stockable',
    soldByWeight: false,
  });
  const prices = new FakePriceRepository(harness.store);
  let variantId: string | null = null;
  if (options.withVariant === true) {
    const variant = await variants.create({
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
    businessId,
    unidades: units,
    productRepository: products,
    variantRepository: variants,
    priceRepository: prices,
    unidadId: unidad.id,
    listId: list.id,
    otherListId: other.id,
    productId: product.product.id,
    variantId,
  };
}

function priceAt(
  harness: Awaited<ReturnType<typeof withProduct>>,
  options: {
    readonly amount: string;
    readonly variantId?: string | null;
    readonly priceListId?: string;
    readonly validFrom?: string;
    readonly validTo?: string | null;
  },
) {
  return harness.priceRepository.create({
    businessId: harness.businessId,
    priceListId: options.priceListId ?? harness.listId,
    productId: harness.productId,
    variantId: options.variantId ?? null,
    unitId: harness.unidadId,
    currency: 'CUP',
    amount: options.amount,
    validFrom: new Date(options.validFrom ?? PAST),
    validTo:
      options.validTo === undefined || options.validTo === null ? null : new Date(options.validTo),
    actorUserId: harness.fixture.owner.id,
  });
}

describe('the resolution order (S38)', () => {
  it('prefers the variant price over the product-level one', async () => {
    const harness = await withProduct({ withVariant: true });
    await priceAt(harness, { amount: '19.99' });
    const variantPrice = await priceAt(harness, {
      amount: '21.99',
      variantId: harness.variantId,
    });

    const resolved = await harness.service.resolve({
      businessId: harness.businessId,
      productId: harness.productId,
      variantId: harness.variantId,
      unitId: harness.unidadId,
      currency: 'CUP',
      at: new Date(NOW),
    });

    expect(resolved?.id).toBe(variantPrice.id);
    expect(resolved?.amount).toBe('21.99000000');
  });

  it('answers the product-level price when the variant has none', async () => {
    const harness = await withProduct({ withVariant: true });
    const productLevel = await priceAt(harness, { amount: '19.99' });

    const resolved = await harness.service.resolve({
      businessId: harness.businessId,
      productId: harness.productId,
      variantId: harness.variantId,
      unitId: harness.unidadId,
      currency: 'CUP',
      at: new Date(NOW),
    });
    expect(resolved?.id).toBe(productLevel.id);
  });

  it('answers nothing when no price applies, and keeps the range half-open', async () => {
    const harness = await withProduct();
    await priceAt(harness, { amount: '19.99', validFrom: PAST, validTo: LATER });

    expect(
      await harness.service.resolve({
        businessId: harness.businessId,
        productId: harness.productId,
        variantId: null,
        unitId: harness.unidadId,
        currency: 'CUP',
        at: new Date(LATER),
      }),
    ).toBeNull();

    expect(
      await harness.service.resolve({
        businessId: harness.businessId,
        productId: harness.productId,
        variantId: null,
        unitId: harness.unidadId,
        currency: 'EUR',
        at: new Date(NOW),
      }),
    ).toBeNull();
  });

  it('uses the default list when the request names none', async () => {
    const harness = await withProduct();
    const price = await priceAt(harness, { amount: '19.99' });

    const resolved = await harness.service.resolve({
      businessId: harness.businessId,
      productId: harness.productId,
      variantId: null,
      unitId: harness.unidadId,
      currency: 'CUP',
      at: new Date(NOW),
    });
    expect(resolved?.id).toBe(price.id);
  });

  it('answers nothing for an inactive list, product or variant (S38)', async () => {
    const harness = await withProduct({ withVariant: true });
    await priceAt(harness, { amount: '19.99' });
    await priceAt(harness, { amount: '21.99', variantId: harness.variantId });

    const query = {
      businessId: harness.businessId,
      productId: harness.productId,
      variantId: harness.variantId,
      unitId: harness.unidadId,
      currency: 'CUP',
      at: new Date(NOW),
    };
    expect(await harness.service.resolve(query)).not.toBeNull();

    await harness.variantRepository.setActive({
      id: harness.variantId!,
      businessId: harness.businessId,
      isActive: false,
    });
    expect(await harness.service.resolve(query)).toBeNull();

    await harness.variantRepository.setActive({
      id: harness.variantId!,
      businessId: harness.businessId,
      isActive: true,
    });
    await harness.productRepository.setActive({
      id: harness.productId,
      businessId: harness.businessId,
      isActive: false,
    });
    expect(await harness.service.resolve(query)).toBeNull();

    await harness.productRepository.setActive({
      id: harness.productId,
      businessId: harness.businessId,
      isActive: true,
    });
    // Another list prices the product while it is active, and stops the moment it
    // is deactivated: a price of an inactive list resolves to nothing (S38). The
    // default list cannot be deactivated (S35), which is why this uses the second.
    const otherPrice = await priceAt(harness, {
      amount: '17.99',
      priceListId: harness.otherListId,
    });
    expect(
      (
        await harness.service.resolve({
          ...query,
          variantId: null,
          priceListId: harness.otherListId,
        })
      )?.id,
    ).toBe(otherPrice.id);
    await harness.priceLists.setActive({
      id: harness.otherListId,
      businessId: harness.businessId,
      isActive: false,
    });
    expect(
      await harness.service.resolve({
        ...query,
        variantId: null,
        priceListId: harness.otherListId,
      }),
    ).toBeNull();
    expect(await harness.service.resolve({ ...query, variantId: null })).not.toBeNull();
  });

  it('answers nothing for an unknown product, variant or list', async () => {
    const harness = await withProduct();
    const missing = '00000000-0000-4000-8000-000000000000';

    for (const query of [
      {
        businessId: harness.businessId,
        productId: missing,
        variantId: null,
        unitId: harness.unidadId,
        currency: 'CUP',
        at: new Date(NOW),
      },
      {
        businessId: harness.businessId,
        productId: harness.productId,
        variantId: missing,
        unitId: harness.unidadId,
        currency: 'CUP',
        at: new Date(NOW),
      },
      {
        businessId: harness.businessId,
        productId: harness.productId,
        variantId: null,
        unitId: harness.unidadId,
        currency: 'CUP',
        at: new Date(NOW),
        priceListId: missing,
      },
      {
        businessId: harness.businessId,
        productId: harness.productId,
        variantId: null,
        unitId: harness.unidadId,
        currency: 'CUP',
        at: new Date(NOW),
        priceListId: harness.listId,
      },
    ]) {
      expect(await harness.service.resolve(query)).toBeNull();
    }
  });

  it('resolves inside the caller’s unit of work instead of opening one', async () => {
    const harness = await withProduct();
    const before = harness.unitOfWork.runs;
    await harness.service.resolve({
      businessId: harness.businessId,
      productId: harness.productId,
      variantId: null,
      unitId: harness.unidadId,
      currency: 'CUP',
      at: new Date(NOW),
    });
    expect(harness.unitOfWork.runs).toBe(before);
  });
});

describe('the resolution service wiring (S38)', () => {
  it('is built from ports and does not read the trail', async () => {
    const fixture = actorFixture();
    const store = fixture.store;
    const audit = new FakeCatalogAuditRepository(store);
    const service = new PriceResolutionService({
      unitOfWork: new FakeUnitOfWork(store),
      priceLists: new FakePriceListRepository(store),
      prices: new FakePriceRepository(store),
      products: new FakeProductRepository(store),
      variants: new FakeVariantRepository(store),
      clock: new FakeClock(new Date(NOW)),
    });
    expect(service).toBeInstanceOf(PriceResolutionService);
    expect(store.audit).toEqual([]);
    expect(
      await service.resolve({
        businessId: store.actors[0]!.businessId,
        productId: '00000000-0000-4000-8000-000000000000',
        variantId: null,
        unitId: '00000000-0000-4000-8000-000000000000',
        currency: 'CUP',
      }),
    ).toBeNull();
    expect(audit).toBeInstanceOf(FakeCatalogAuditRepository);
  });
});
