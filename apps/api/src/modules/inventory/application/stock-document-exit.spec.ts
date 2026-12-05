import { describe, expect, it } from 'vitest';
import {
  INVENTORY_ERROR_MESSAGES,
  INVENTORY_VALIDATION_MESSAGES,
  type CreateStockDocumentRequest,
} from '@mipyme-os/contracts';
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
  InsufficientStockError,
  InventoryForbiddenError,
  InventoryValidationError,
} from '../domain/inventory-errors';

/**
 * Posting the exit documents (S19, S20, S21, S23).
 *
 * An exit (`issue` or `adjustment_out`) consumes the layers of its stock key oldest
 * first, writes **one kardex row per consumed layer** with that layer's cost and
 * currency, moves the balance and answers what it cost **per currency**, never as a
 * single total. The rules proven here on the fakes:
 *
 * - FIFO order by `received_at` and then `id`, and no layer takes more than it holds;
 * - an exit never carries a cost: the layers decide it (S21);
 * - with negative stock off, an exit beyond the balance is refused with the contract's
 *   `insufficientStock` and **nothing** is written — no counter, no document, no kardex
 *   row, no layer touched, no balance moved, no event;
 * - with negative stock on, the part no layer covered is one extra `uncovered` row: at
 *   the most recent layer's cost and currency, or `CUP` and zero when the key never had
 *   a layer (the T16 review advisory);
 * - two lines on different keys take the balance locks in the order of `lock-order.ts`,
 *   whatever order the request sent them in (S20).
 */
const NOW = new Date('2026-12-04T10:00:00.000Z');

function fixture() {
  const actors = actorFixture();
  const store = actors.store;
  const clock = new FakeClock(NOW);
  const balances = new FakeStockBalanceRepository(store);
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
  return {
    actors,
    store,
    clock,
    balances,
    service,
    session: { userId: actors.owner.id, businessId: actors.businessId },
  };
}

type Fixture = ReturnType<typeof fixture>;

/** A stockable product of the business, counted in whole units unless told otherwise. */
function stockable(store: FakeInventoryStore, productId: string, soldByWeight = false): void {
  store.facts.push({
    productId,
    type: 'stockable',
    isActive: true,
    soldByWeight,
    baseUnitId: 'u1',
    variantIds: [],
    variant: null,
  });
}

async function seedWarehouse(fixtureOf: Fixture): Promise<string> {
  const warehouses = new FakeWarehouseRepository(fixtureOf.store);
  const created = await warehouses.create({
    businessId: fixtureOf.session.businessId,
    branchId: fixtureOf.actors.branchId,
    name: 'Central',
    isDefault: true,
  });
  return created.id;
}

/** A receipt body of one line, which is how a test plants stock and costs. */
function receipt(
  warehouseId: string,
  lines: CreateStockDocumentRequest['lines'],
): CreateStockDocumentRequest {
  return { warehouseId, type: 'receipt', reason: 'Compra', lines };
}

function exitBody(
  warehouseId: string,
  lines: CreateStockDocumentRequest['lines'],
  type: 'issue' | 'adjustment_out' = 'issue',
  reason: string | null = 'Salida a producción',
): CreateStockDocumentRequest {
  return { warehouseId, type, reason, lines };
}

/** Enters `quantity` of `productId` at `unitCost` and `currency`, and returns nothing. */
async function receive(
  fixtureOf: Fixture,
  warehouseId: string,
  productId: string,
  quantity: string,
  unitCost: string,
  currency = 'CUP',
): Promise<void> {
  await fixtureOf.service.post(
    fixtureOf.session,
    receipt(warehouseId, [{ productId, variantId: null, quantity, unitCost, currency }]),
  );
  // A later receipt is a later layer: the FIFO order starts at `received_at`.
  fixtureOf.clock.advance(1_000);
}

function balanceOf(fixtureOf: Fixture, warehouseId: string, productId: string): string {
  const balance = fixtureOf.store.balanceOf({
    businessId: fixtureOf.session.businessId,
    warehouseId,
    productId,
    variantId: null,
  });
  if (balance === undefined) {
    throw new Error('la clave no tiene fila de existencias');
  }
  return balance.quantity;
}

function layersOf(fixtureOf: Fixture, productId: string) {
  return fixtureOf.store.layers.filter((layer) => layer.productId === productId);
}

describe('posting an exit (S19, S21)', () => {
  it('consumes the layers oldest first and writes one row per layer with its cost', async () => {
    const fixtureOf = fixture();
    const { store, service, session } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p1');
    await receive(fixtureOf, warehouseId, 'p1', '5', '10');
    await receive(fixtureOf, warehouseId, 'p1', '5', '12');

    const detail = await service.post(
      session,
      exitBody(warehouseId, [{ productId: 'p1', variantId: null, quantity: '8' }]),
    );

    expect(detail).toMatchObject({
      type: 'issue',
      number: 1,
      warehouseId,
      reason: 'Salida a producción',
      status: 'posted',
      reversesDocumentId: null,
      lineCount: 1,
      lines: [{ lineNumber: 1, productId: 'p1', quantity: '8', unitCost: null, currency: null }],
      // S19: 5 at 10 plus 3 at 12, in CUP and never as a single total across currencies.
      costs: [{ currency: 'CUP', amount: '86' }],
    });

    const layers = layersOf(fixtureOf, 'p1');
    expect(layers.map((layer) => layer.quantityRemaining)).toEqual(['0', '2']);

    const rows = store.kardex.filter((row) => row.documentId === detail.id);
    // Two kardex rows for the exit, one per consumed layer, with each layer's cost.
    expect(rows.map((row) => [row.quantity, row.unitCost, row.currency])).toEqual([
      ['-5', '10', 'CUP'],
      ['-3', '12', 'CUP'],
    ]);
    expect(rows.every((row) => row.uncovered === false && row.layerId !== null)).toBe(true);
    expect(balanceOf(fixtureOf, warehouseId, 'p1')).toBe('2.0000');
    // One event per posted document (S22).
    expect(store.outbox).toHaveLength(3);
    expect(store.outbox.at(-1)?.payload).toMatchObject({ documentId: detail.id, type: 'issue' });
  });

  it('reports the cost per currency and never adds two of them (S19)', async () => {
    const fixtureOf = fixture();
    const { store, service, session } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p1');
    await receive(fixtureOf, warehouseId, 'p1', '2', '10', 'CUP');
    await receive(fixtureOf, warehouseId, 'p1', '2', '5', 'USD');

    const detail = await service.post(
      session,
      exitBody(warehouseId, [{ productId: 'p1', variantId: null, quantity: '3' }]),
    );

    expect(detail.costs).toEqual([
      { currency: 'CUP', amount: '20' },
      { currency: 'USD', amount: '5' },
    ]);
  });

  it('posts an adjustment_out, which needs no reason, and refuses a cost on any exit', async () => {
    const fixtureOf = fixture();
    const { store, service, session } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p1');
    await receive(fixtureOf, warehouseId, 'p1', '5', '10');

    const detail = await service.post(
      session,
      exitBody(
        warehouseId,
        [{ productId: 'p1', variantId: null, quantity: '1' }],
        'adjustment_out',
        null,
      ),
    );
    expect(detail.type).toBe('adjustment_out');

    await expect(
      service.post(
        session,
        exitBody(warehouseId, [
          { productId: 'p1', variantId: null, quantity: '1', unitCost: '3', currency: 'CUP' },
        ]),
      ),
    ).rejects.toBeInstanceOf(CostNotAllowedError);
  });

  it('refuses a manual exit without a reason (S21)', async () => {
    const fixtureOf = fixture();
    const { store, service, session } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p1');
    await receive(fixtureOf, warehouseId, 'p1', '1', '10');
    const before = store.snapshot();

    const failure = await service
      .post(
        session,
        exitBody(warehouseId, [{ productId: 'p1', variantId: null, quantity: '1' }], 'issue', ' '),
      )
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(InventoryValidationError);
    expect((failure as InventoryValidationError).field).toBe('reason');
    expect((failure as Error).message).toBe(INVENTORY_VALIDATION_MESSAGES.documentReasonRequired);
    expect(store.documents).toEqual(before.documents);
  });

  it('locks the balances of two lines in the fixed order, whatever the request sends (S20)', async () => {
    const fixtureOf = fixture();
    const { store, service, session, balances } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p1');
    stockable(store, 'p2');
    await receive(fixtureOf, warehouseId, 'p1', '1', '10');
    await receive(fixtureOf, warehouseId, 'p2', '1', '10');
    // Only the locks of the exit are the subject of this test; the receipts are setup.
    balances.locked.length = 0;

    await service.post(
      session,
      exitBody(warehouseId, [
        { productId: 'p2', variantId: null, quantity: '1' },
        { productId: 'p1', variantId: null, quantity: '1' },
      ]),
    );

    const productIds = balances.locked.map((key) => key.split('|')[1] ?? '');
    const ordered = [...productIds].sort((left, right) => (left < right ? -1 : 1));
    expect(productIds).toEqual(ordered);
  });
});

describe('insufficient stock and negative stock (S20, S23)', () => {
  it('refuses an exit beyond the balance with the contract message and writes nothing', async () => {
    const fixtureOf = fixture();
    const { store, service, session } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p1');
    await receive(fixtureOf, warehouseId, 'p1', '5', '10');
    const before = store.snapshot();

    const failure = await service
      .post(session, exitBody(warehouseId, [{ productId: 'p1', variantId: null, quantity: '6' }]))
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(InsufficientStockError);
    expect((failure as Error).message).toBe(INVENTORY_ERROR_MESSAGES.insufficientStock);
    // Nothing at all: no counter advanced, no document, no kardex row, no layer touched.
    expect(store.counters).toEqual(before.counters);
    expect(store.documents).toEqual(before.documents);
    expect(store.lines).toEqual(before.lines);
    expect(store.kardex).toEqual(before.kardex);
    expect(store.layers).toEqual(before.layers);
    expect(store.balances).toEqual(before.balances);
    expect(store.outbox).toEqual(before.outbox);
  });

  it('refuses an exit that would push the balance below zero even when layers remain (S20)', async () => {
    // An uncovered exit of an enabled period leaves the balance under the layer sum; the
    // layers then suffice for the quantity and the balance still would not.
    const fixtureOf = fixture();
    const { store, service, session } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p1');
    await receive(fixtureOf, warehouseId, 'p1', '5', '10');
    store.settings.push({ businessId: fixtureOf.session.businessId, allowNegativeStock: true });
    await service.post(
      session,
      exitBody(warehouseId, [{ productId: 'p1', variantId: null, quantity: '8' }]),
    );
    expect(balanceOf(fixtureOf, warehouseId, 'p1')).toBe('-3.0000');
    await receive(fixtureOf, warehouseId, 'p1', '5', '10');
    // Layers hold 5; the balance is 2.
    expect(balanceOf(fixtureOf, warehouseId, 'p1')).toBe('2.0000');
    const settings = store.settings[0];
    if (settings === undefined) {
      throw new Error('la fila de ajustes no existe');
    }
    settings.allowNegativeStock = false;
    const before = store.snapshot();

    await expect(
      service.post(
        session,
        exitBody(warehouseId, [{ productId: 'p1', variantId: null, quantity: '3' }]),
      ),
    ).rejects.toBeInstanceOf(InsufficientStockError);
    expect(store.kardex).toEqual(before.kardex);
    expect(store.balances).toEqual(before.balances);
  });

  it('records the uncovered part at the most recent layer cost when negative stock is on (S23)', async () => {
    const fixtureOf = fixture();
    const { store, service, session } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p1');
    store.settings.push({ businessId: fixtureOf.session.businessId, allowNegativeStock: true });
    await receive(fixtureOf, warehouseId, 'p1', '5', '10');
    await receive(fixtureOf, warehouseId, 'p1', '2', '12', 'USD');

    const detail = await service.post(
      session,
      exitBody(warehouseId, [{ productId: 'p1', variantId: null, quantity: '9' }]),
    );

    const rows = store.kardex.filter((row) => row.documentId === detail.id);
    expect(rows.map((row) => [row.quantity, row.unitCost, row.currency, row.uncovered])).toEqual([
      ['-5', '10', 'CUP', false],
      ['-2', '12', 'USD', false],
      ['-2', '12', 'USD', true],
    ]);
    expect(rows.at(-1)?.layerId).toBeNull();
    // The balance may go below zero only here, and the layers stop at zero.
    expect(balanceOf(fixtureOf, warehouseId, 'p1')).toBe('-2.0000');
    expect(layersOf(fixtureOf, 'p1').map((layer) => layer.quantityRemaining)).toEqual(['0', '0']);
    expect(detail.costs).toEqual([
      { currency: 'CUP', amount: '50' },
      { currency: 'USD', amount: '48' },
    ]);
  });

  it('values the uncovered part at CUP and zero when the key never had a layer (S23)', async () => {
    const fixtureOf = fixture();
    const { store, service, session } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p1');
    store.settings.push({ businessId: fixtureOf.session.businessId, allowNegativeStock: true });

    const detail = await service.post(
      session,
      exitBody(warehouseId, [{ productId: 'p1', variantId: null, quantity: '3' }]),
    );

    const rows = store.kardex.filter((row) => row.documentId === detail.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      quantity: '-3',
      unitCost: '0',
      currency: 'CUP',
      uncovered: true,
      layerId: null,
    });
    expect(balanceOf(fixtureOf, warehouseId, 'p1')).toBe('-3.0000');
    expect(detail.costs).toEqual([{ currency: 'CUP', amount: '0' }]);
  });

  it('refuses a cashier the exit and changes nothing (S24)', async () => {
    const fixtureOf = fixture();
    const { actors, store, service, session } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p1');
    await receive(fixtureOf, warehouseId, 'p1', '1', '10');
    actors.setRole(actors.owner.id, 'cashier');
    const before = store.snapshot();

    await expect(
      service.post(
        session,
        exitBody(warehouseId, [{ productId: 'p1', variantId: null, quantity: '1' }]),
      ),
    ).rejects.toBeInstanceOf(InventoryForbiddenError);
    expect(store.kardex).toEqual(before.kardex);
    expect(store.balances).toEqual(before.balances);
  });
});
