import { describe, expect, it } from 'vitest';
import { INVENTORY_ERROR_MESSAGES, type CreateStockDocumentRequest } from '@mipyme-os/contracts';
import {
  FakeClock,
  FakeInventoryActorRepository,
  FakeInventoryAuditRepository,
  FakeInventoryDocumentRepository,
  FakeInventorySettingsRepository,
  FakeKardexRepository,
  FakeOutboxRepository,
  FakeStockBalanceRepository,
  FakeStockFactsReader,
  FakeStockLayerRepository,
  FakeUnitOfWork,
  FakeWarehouseRepository,
  actorFixture,
  type FakeInventoryStore,
} from '../testing/inventory-fakes.test-support';
import { StockDocumentService } from './stock-document.service';
import {
  CostNotAllowedError,
  DuplicateDocumentLineError,
  EmptyDocumentError,
  InvalidQuantityError,
  InventoryForbiddenError,
  InventoryValidationError,
  MissingUnitCostError,
  ProductNotStockableError,
  QuantityNotPositiveError,
  UnknownDocumentError,
  UnknownProductError,
  UnknownVariantError,
  UnknownWarehouseError,
  VariantForeignError,
  VariantNotAllowedError,
  VariantRequiredError,
} from '../domain/inventory-errors';

/**
 * Posting an entry document (S18, S19, S21, S22).
 *
 * Every rule of the posting is proven here on the fakes: one document with sequential
 * numbers per business and type, one line per stock key, one FIFO layer per line with the
 * instant of the document, one kardex row per line naming that layer, the balance moved by
 * the line quantity, one outbox event, and the refusal of a product that cannot hold stock,
 * of a wrong variant, of a repeated key, of a cost the type does not carry and of a
 * warehouse that is not there. A rejected posting leaves no counter, no document, no layer,
 * no kardex row, no balance and no event behind (the fake unit of work rolls it back like
 * the real one).
 */
const NOW = new Date('2026-12-04T10:00:00.000Z');

function fixture() {
  const actors = actorFixture();
  const store = actors.store;
  const balances = new FakeStockBalanceRepository(store);
  const clock = new FakeClock(NOW);
  const service = new StockDocumentService({
    unitOfWork: new FakeUnitOfWork(store),
    actors: new FakeInventoryActorRepository(store),
    warehouses: new FakeWarehouseRepository(store),
    documents: new FakeInventoryDocumentRepository(store),
    balances,
    layers: new FakeStockLayerRepository(store),
    kardex: new FakeKardexRepository(store),
    outbox: new FakeOutboxRepository(store),
    stockFacts: new FakeStockFactsReader(store),
    audit: new FakeInventoryAuditRepository(store),
    settings: new FakeInventorySettingsRepository(store),
    clock,
  });
  const session = { userId: actors.owner.id, businessId: actors.businessId };
  return { actors, store, balances, clock, service, session };
}

/** A stockable product of the business, counted in whole units unless told otherwise. */
function stockable(
  store: FakeInventoryStore,
  productId: string,
  options: {
    readonly soldByWeight?: boolean;
    readonly type?: 'stockable' | 'service' | 'combo';
    readonly variantIds?: readonly string[];
    /** The variant the request will name; the catalog finds it in the business. */
    readonly variantId?: string;
  } = {},
): void {
  const variantIds = options.variantIds ?? [];
  store.facts.push({
    productId,
    type: options.type ?? 'stockable',
    isActive: true,
    soldByWeight: options.soldByWeight ?? false,
    baseUnitId: 'u1',
    variantIds,
    variant:
      options.variantId === undefined ? null : { id: options.variantId, productId, isActive: true },
  });
}

function body(
  warehouseId: string,
  overrides: Partial<CreateStockDocumentRequest> = {},
): CreateStockDocumentRequest {
  return {
    warehouseId,
    type: 'receipt',
    reason: 'Compra a proveedor',
    lines: [{ productId: 'p1', variantId: null, quantity: '5', unitCost: '10.5', currency: 'CUP' }],
    ...overrides,
  };
}

/** Posts one warehouse and returns its id, through the repository the service uses. */
async function seedWarehouse(fixtureOf: ReturnType<typeof fixture>): Promise<string> {
  const warehouses = new FakeWarehouseRepository(fixtureOf.store);
  const created = await warehouses.create({
    businessId: fixtureOf.session.businessId,
    branchId: fixtureOf.actors.branchId,
    name: 'Central',
    isDefault: true,
  });
  return created.id;
}

describe('posting a receipt (S21, S19, S18, S22)', () => {
  it('posts the document with its line, layer, kardex row, balance and event', async () => {
    const fixtureOf = fixture();
    const { store, service, session } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p1');

    const detail = await service.post(session, body(warehouseId));

    expect(detail).toMatchObject({
      type: 'receipt',
      number: 1,
      warehouseId,
      reason: 'Compra a proveedor',
      actorUserId: session.userId,
      occurredAt: NOW.toISOString(),
      status: 'posted',
      reversesDocumentId: null,
      lineCount: 1,
      lines: [
        {
          lineNumber: 1,
          productId: 'p1',
          variantId: null,
          quantity: '5',
          unitCost: '10.5',
          currency: 'CUP',
        },
      ],
    });

    expect(store.layers).toHaveLength(1);
    expect(store.layers[0]).toMatchObject({
      documentId: detail.id,
      productId: 'p1',
      quantityReceived: '5',
      quantityRemaining: '5',
      unitCost: '10.5',
      currency: 'CUP',
      receivedAt: NOW,
    });

    expect(store.kardex).toHaveLength(1);
    expect(store.kardex[0]).toMatchObject({
      documentId: detail.id,
      documentType: 'receipt',
      lineNumber: 1,
      quantity: '5',
      unitCost: '10.5',
      currency: 'CUP',
      layerId: store.layers[0]?.id,
      uncovered: false,
      actorUserId: session.userId,
      occurredAt: NOW,
    });

    expect(store.balances).toHaveLength(1);
    expect(store.balances[0]).toMatchObject({ warehouseId, productId: 'p1', variantId: null });
    expect(Number(store.balances[0]?.quantity)).toBe(5);

    expect(store.outbox).toEqual([
      {
        businessId: session.businessId,
        type: 'inventory_document_posted',
        payload: {
          documentId: detail.id,
          type: 'receipt',
          number: 1,
          warehouseId,
          occurredAt: NOW.toISOString(),
        },
        occurredAt: NOW,
      },
    ]);
    // Documents post; they are not an audited change of a warehouse or of the setting.
    expect(store.audit).toEqual([]);
  });

  it('locks the product rows share, in id order, before the counter and the balances (S23)', async () => {
    const fixtureOf = fixture();
    const { store, service, session } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p2');
    stockable(store, 'p9');
    store.calls.length = 0;

    // The body names the products in the opposite order on purpose: the posting takes
    // the locks of the catalog in `id` order, so an edit of the product and a movement
    // of another post cannot wait for each other in a cycle (S23, S20).
    await service.post(
      session,
      body(warehouseId, {
        lines: [
          { productId: 'p9', variantId: null, quantity: '1', unitCost: '10', currency: 'CUP' },
          { productId: 'p2', variantId: null, quantity: '1', unitCost: '10', currency: 'CUP' },
        ],
      }),
    );

    expect(store.calls).toEqual([
      'warehouse',
      'facts:share:p2',
      'facts:share:p9',
      'counter',
      `balance:p2`,
      `balance:p9`,
    ]);
  });

  it('numbers the documents per business and type, and adds the quantities', async () => {
    const fixtureOf = fixture();
    const { store, service, session } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p1');

    const first = await service.post(session, body(warehouseId));
    const second = await service.post(session, body(warehouseId));
    const adjustment = await service.post(
      session,
      body(warehouseId, {
        type: 'adjustment_in',
        lines: [
          { productId: 'p1', variantId: null, quantity: '1', unitCost: '10', currency: 'CUP' },
        ],
      }),
    );

    expect([first.number, second.number, adjustment.number]).toEqual([1, 2, 1]);
    expect(Number(store.balances[0]?.quantity)).toBe(11);
    expect(store.layers).toHaveLength(3);
    expect(store.outbox).toHaveLength(3);
  });

  it('locks the balance rows in the fixed order of the domain (S20)', async () => {
    const fixtureOf = fixture();
    const { store, balances, service, session } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p-b');
    stockable(store, 'p-a');
    stockable(store, 'p-c', { variantIds: ['v2'], variantId: 'v2' });

    await service.post(
      session,
      body(warehouseId, {
        lines: [
          { productId: 'p-c', variantId: 'v2', quantity: '1', unitCost: '1', currency: 'CUP' },
          { productId: 'p-b', variantId: null, quantity: '1', unitCost: '1', currency: 'CUP' },
          { productId: 'p-a', variantId: null, quantity: '1', unitCost: '1', currency: 'CUP' },
        ],
      }),
    );

    expect(balances.locked).toEqual([
      `${warehouseId}|p-a|`,
      `${warehouseId}|p-b|`,
      `${warehouseId}|p-c|v2`,
    ]);
  });

  it('posts an entrance adjustment with its cost, as decided for T17 (S21)', async () => {
    const fixtureOf = fixture();
    const { store, service, session } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p1');

    const detail = await service.post(
      session,
      body(warehouseId, {
        type: 'adjustment_in',
        lines: [
          { productId: 'p1', variantId: null, quantity: '2', unitCost: '3', currency: 'USD' },
        ],
      }),
    );

    expect(detail.type).toBe('adjustment_in');
    expect(store.layers[0]).toMatchObject({ unitCost: '3', currency: 'USD' });
  });
});

describe('refusing an entry document (S18, S19, S21)', () => {
  async function refused(
    run: (fixtureOf: ReturnType<typeof fixture>, warehouseId: string) => Promise<unknown>,
    seed: (store: FakeInventoryStore) => void = () => undefined,
  ): Promise<{ store: FakeInventoryStore; error: unknown }> {
    const fixtureOf = fixture();
    const warehouseId = await seedWarehouse(fixtureOf);
    seed(fixtureOf.store);
    const before = fixtureOf.store.snapshot();
    let error: unknown;
    try {
      await run(fixtureOf, warehouseId);
      throw new Error('la petición tenía que ser rechazada');
    } catch (caught) {
      error = caught;
    }
    const { store } = fixtureOf;
    expect(store.counters).toEqual(before.counters);
    expect(store.documents).toEqual(before.documents);
    expect(store.lines).toEqual(before.lines);
    expect(store.layers).toEqual(before.layers);
    expect(store.kardex).toEqual(before.kardex);
    expect(store.balances).toEqual(before.balances);
    expect(store.outbox).toEqual(before.outbox);
    return { store, error };
  }

  it('refuses a service or a combo product (400)', async () => {
    const { error } = await refused(
      ({ service, session }, warehouseId) => service.post(session, body(warehouseId)),
      (store) => stockable(store, 'p1', { type: 'service' }),
    );
    expect(error).toBeInstanceOf(ProductNotStockableError);
    expect((error as Error).message).toBe(INVENTORY_ERROR_MESSAGES.productNotStockable);
  });

  it('refuses the wrong variant: missing, foreign or forbidden (400)', async () => {
    const missing = await refused(
      ({ service, session }, warehouseId) => service.post(session, body(warehouseId)),
      (store) => stockable(store, 'p1', { variantIds: ['v1'] }),
    );
    expect(missing.error).toBeInstanceOf(VariantRequiredError);

    const foreign = await refused(
      ({ service, session }, warehouseId) =>
        service.post(
          session,
          body(warehouseId, {
            lines: [
              { productId: 'p1', variantId: 'v9', quantity: '1', unitCost: '1', currency: 'CUP' },
            ],
          }),
        ),
      (store) => {
        stockable(store, 'p1', { variantIds: ['v1'] });
        store.facts.push({
          productId: 'p9',
          type: 'stockable',
          isActive: true,
          soldByWeight: false,
          baseUnitId: 'u1',
          variantIds: ['v9'],
          variant: { id: 'v9', productId: 'p9', isActive: true },
        });
      },
    );
    expect(foreign.error).toBeInstanceOf(VariantForeignError);

    const notAllowed = await refused(
      ({ service, session }, warehouseId) =>
        service.post(
          session,
          body(warehouseId, {
            lines: [
              { productId: 'p1', variantId: 'v1', quantity: '1', unitCost: '1', currency: 'CUP' },
            ],
          }),
        ),
      (store) => {
        stockable(store, 'p1');
        // The variant exists in the business; the product simply has none.
        stockable(store, 'p9', { variantIds: ['v1'], variantId: 'v1' });
      },
    );
    expect(notAllowed.error).toBeInstanceOf(VariantNotAllowedError);
  });

  it('refuses an unknown product, an unknown variant and an unknown warehouse (404)', async () => {
    const unknownProduct = await refused(({ service, session }, warehouseId) =>
      service.post(session, body(warehouseId)),
    );
    expect(unknownProduct.error).toBeInstanceOf(UnknownProductError);

    const unknownVariant = await refused(
      ({ service, session }, warehouseId) =>
        service.post(
          session,
          body(warehouseId, {
            lines: [
              { productId: 'p1', variantId: 'v9', quantity: '1', unitCost: '1', currency: 'CUP' },
            ],
          }),
        ),
      (store) => stockable(store, 'p1', { variantIds: ['v1'] }),
    );
    expect(unknownVariant.error).toBeInstanceOf(UnknownVariantError);

    const fixtureOf = fixture();
    stockable(fixtureOf.store, 'p1');
    const before = fixtureOf.store.snapshot();
    await expect(
      fixtureOf.service.post(fixtureOf.session, body('00000000-0000-4000-8000-000000000000')),
    ).rejects.toBeInstanceOf(UnknownWarehouseError);
    expect(fixtureOf.store.documents).toEqual(before.documents);
  });

  it('refuses an empty document and a repeated stock key (400)', async () => {
    const empty = await refused(
      ({ service, session }, warehouseId) =>
        service.post(session, body(warehouseId, { lines: [] })),
      (store) => stockable(store, 'p1'),
    );
    expect(empty.error).toBeInstanceOf(EmptyDocumentError);

    const duplicate = await refused(
      ({ service, session }, warehouseId) =>
        service.post(
          session,
          body(warehouseId, {
            lines: [
              { productId: 'p1', variantId: null, quantity: '1', unitCost: '1', currency: 'CUP' },
              { productId: 'p1', variantId: null, quantity: '2', unitCost: '1', currency: 'CUP' },
            ],
          }),
        ),
      (store) => stockable(store, 'p1'),
    );
    expect(duplicate.error).toBeInstanceOf(DuplicateDocumentLineError);
  });

  it('refuses a decimal quantity for a product not sold by weight, and zero (400)', async () => {
    const fractional = await refused(
      ({ service, session }, warehouseId) =>
        service.post(
          session,
          body(warehouseId, {
            lines: [
              { productId: 'p1', variantId: null, quantity: '1.5', unitCost: '1', currency: 'CUP' },
            ],
          }),
        ),
      (store) => stockable(store, 'p1'),
    );
    expect(fractional.error).toBeInstanceOf(InvalidQuantityError);

    const zero = await refused(
      ({ service, session }, warehouseId) =>
        service.post(
          session,
          body(warehouseId, {
            lines: [
              { productId: 'p1', variantId: null, quantity: '0', unitCost: '1', currency: 'CUP' },
            ],
          }),
        ),
      (store) => stockable(store, 'p1'),
    );
    expect(zero.error).toBeInstanceOf(QuantityNotPositiveError);
  });

  it('refuses an entry without its cost, receipt and entrance adjustment alike (400)', async () => {
    for (const type of ['receipt', 'adjustment_in'] as const) {
      const { error } = await refused(
        ({ service, session }, warehouseId) =>
          service.post(
            session,
            body(warehouseId, {
              type,
              lines: [{ productId: 'p1', variantId: null, quantity: '1' }],
            }),
          ),
        (store) => stockable(store, 'p1'),
      );
      expect(error, type).toBeInstanceOf(MissingUnitCostError);
      expect((error as Error).message).toBe(INVENTORY_ERROR_MESSAGES.missingUnitCost);
    }
  });

  it('refuses a cost on an exit line (400)', async () => {
    // The exit itself is posted by the exit spec; here the domain rule of the cost pair
    // is what is proven: an exit that names a cost cannot be posted.
    const fixtureOf = fixture();
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(fixtureOf.store, 'p1');
    await expect(
      fixtureOf.service.post(
        fixtureOf.session,
        body(warehouseId, {
          type: 'issue',
          lines: [
            { productId: 'p1', variantId: null, quantity: '1', unitCost: '1', currency: 'CUP' },
          ],
        }),
      ),
    ).rejects.toBeInstanceOf(CostNotAllowedError);
  });

  it('refuses a deactivated warehouse (400) and a cashier (403), changing nothing', async () => {
    const fixtureOf = fixture();
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(fixtureOf.store, 'p1');
    fixtureOf.store.warehouses = fixtureOf.store.warehouses.map((warehouse) => ({
      ...warehouse,
      isActive: false,
    }));
    const before = fixtureOf.store.snapshot();

    await expect(
      fixtureOf.service.post(fixtureOf.session, body(warehouseId)),
    ).rejects.toBeInstanceOf(InventoryValidationError);
    expect(fixtureOf.store.documents).toEqual(before.documents);

    fixtureOf.actors.setRole(fixtureOf.actors.owner.id, 'cashier');
    await expect(
      fixtureOf.service.post(fixtureOf.session, body(warehouseId)),
    ).rejects.toBeInstanceOf(InventoryForbiddenError);
    expect(fixtureOf.store.documents).toEqual(before.documents);
  });
});

describe('reading the posted documents (S21)', () => {
  it('lists newest first and returns the detail with its lines', async () => {
    const fixtureOf = fixture();
    const { store, service, session, actors, clock } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p1');
    const first = await service.post(session, body(warehouseId));
    // Two postings of one business are two instants; the list is newest first.
    clock.advance(1_000);
    const second = await service.post(session, body(warehouseId));

    const page = await service.list(session, { limit: 1 });
    expect(page.documents.map((document) => document.id)).toEqual([second.id]);
    expect(page.documents[0]).toMatchObject({ number: 2, type: 'receipt', lineCount: 1 });

    const detail = await service.get(session, first.id);
    expect(detail.lines).toHaveLength(1);

    // A document of another business is the same 404 as one that never existed.
    const otherSession = { userId: actors.otherOwner.id, businessId: actors.otherBusinessId };
    await expect(service.get(otherSession, first.id)).rejects.toBeInstanceOf(UnknownDocumentError);
  });

  it('filters by warehouse and by type', async () => {
    const fixtureOf = fixture();
    const { store, service, session } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p1');
    await service.post(session, body(warehouseId));
    await service.post(session, body(warehouseId, { type: 'adjustment_in' }));

    const receipts = await service.list(session, { type: 'receipt', limit: 10 });
    expect(receipts.documents.map((document) => document.type)).toEqual(['receipt']);
    const adjustments = await service.list(session, { type: 'adjustment_in', limit: 10 });
    expect(adjustments.documents.map((document) => document.type)).toEqual(['adjustment_in']);
  });
});
