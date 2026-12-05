import { describe, expect, it } from 'vitest';
import {
  INVENTORY_ERROR_MESSAGES,
  INVENTORY_VALIDATION_MESSAGES,
  type CreateStockDocumentRequest,
} from '@mipyme-os/contracts';
import {
  FakeClock,
  FakeInventoryActorRepository,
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
import { StockReversalService } from './stock-reversal.service';
import {
  DocumentAlreadyReversedError,
  DocumentNotPostedError,
  InventoryForbiddenError,
  InventoryValidationError,
  ReversalLayersConsumedError,
  ReversalOfReversalError,
  UnknownDocumentError,
} from '../domain/inventory-errors';

/**
 * Reversing a posted document (S21).
 *
 * A document is never edited: the inverse is a `reversal` document that references it,
 * carries its own number and mirrors its lines. Reversing an entry consumes the layers
 * the entry created and is refused once a later exit took part of one; reversing an exit
 * puts back exactly what each kardex row took, layer by layer, and the part no layer
 * covered comes back to the balance only. A document is corrected once, a reversal is
 * never reversed, and every refusal leaves the stored state untouched.
 */
const NOW = new Date('2026-12-04T10:00:00.000Z');

function fixture() {
  const actors = actorFixture();
  const store = actors.store;
  const clock = new FakeClock(NOW);
  const balances = new FakeStockBalanceRepository(store);
  const deps = {
    unitOfWork: new FakeUnitOfWork(store),
    actors: new FakeInventoryActorRepository(store),
    warehouses: new FakeWarehouseRepository(store),
    documents: new FakeInventoryDocumentRepository(store),
    balances,
    layers: new FakeStockLayerRepository(store),
    kardex: new FakeKardexRepository(store),
    outbox: new FakeOutboxRepository(store),
    clock,
  };
  const documents = new StockDocumentService({
    ...deps,
    stockFacts: new FakeStockFactsReader(store),
    audit: {
      append: async () => {
        /* the posting of this block writes no audit row (S22) */
      },
    },
    settings: new FakeInventorySettingsRepository(store),
  });
  const reversals = new StockReversalService(deps);
  return {
    actors,
    store,
    clock,
    documents,
    reversals,
    session: { userId: actors.owner.id, businessId: actors.businessId },
  };
}

type Fixture = ReturnType<typeof fixture>;

function stockable(store: FakeInventoryStore, productId: string): void {
  store.facts.push({
    productId,
    type: 'stockable',
    isActive: true,
    soldByWeight: false,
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

function body(
  warehouseId: string,
  lines: CreateStockDocumentRequest['lines'],
  type: CreateStockDocumentRequest['type'] = 'receipt',
  reason: string | null = 'Compra',
): CreateStockDocumentRequest {
  return { warehouseId, type, reason, lines };
}

async function receive(
  fixtureOf: Fixture,
  warehouseId: string,
  quantity = '5',
  unitCost = '10',
): Promise<string> {
  const posted = await fixtureOf.documents.post(
    fixtureOf.session,
    body(warehouseId, [{ productId: 'p1', variantId: null, quantity, unitCost, currency: 'CUP' }]),
  );
  fixtureOf.clock.advance(1_000);
  return posted.id;
}

async function issue(fixtureOf: Fixture, warehouseId: string, quantity: string): Promise<string> {
  const posted = await fixtureOf.documents.post(
    fixtureOf.session,
    body(
      warehouseId,
      [{ productId: 'p1', variantId: null, quantity }],
      'issue',
      'Salida a producción',
    ),
  );
  fixtureOf.clock.advance(1_000);
  return posted.id;
}

describe('reversing a receipt (S21, S19)', () => {
  it('consumes the layers it created and writes the mirrored kardex rows', async () => {
    const fixtureOf = fixture();
    const { store, reversals, session } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p1');
    const receiptId = await receive(fixtureOf, warehouseId, '5', '10');

    const reversal = await reversals.reverse(session, receiptId, { reason: 'Llegó dañado' });

    expect(reversal).toMatchObject({
      type: 'reversal',
      number: 1,
      warehouseId,
      reason: 'Llegó dañado',
      status: 'posted',
      reversesDocumentId: receiptId,
      lineCount: 1,
      lines: [{ quantity: '5', unitCost: '10', currency: 'CUP' }],
      costs: [{ currency: 'CUP', amount: '50' }],
    });
    const original = store.documents.find((document) => document.id === receiptId);
    expect(original?.reversesDocumentId).toBeNull();

    expect(
      store.layers
        .filter((layer) => layer.productId === 'p1')
        .map((layer) => layer.quantityRemaining),
    ).toEqual(['0']);
    const rows = store.kardex.filter((row) => row.documentId === reversal.id);
    expect(rows.map((row) => [row.quantity, row.unitCost, row.uncovered])).toEqual([
      ['-5', '10', false],
    ]);
    expect(store.balances[0]?.quantity).toBe('0.0000');
    expect(store.outbox.at(-1)?.payload).toMatchObject({
      documentId: reversal.id,
      type: 'reversal',
    });
  });

  it('refuses the reversal once a later exit consumed part of its layers (S21)', async () => {
    const fixtureOf = fixture();
    const { store, reversals, session } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p1');
    const receiptId = await receive(fixtureOf, warehouseId, '5', '10');
    await issue(fixtureOf, warehouseId, '2');
    const before = store.snapshot();

    const failure = await reversals
      .reverse(session, receiptId, { reason: 'Llegó dañado' })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ReversalLayersConsumedError);
    expect((failure as Error).message).toBe(INVENTORY_ERROR_MESSAGES.reversalLayersConsumed);
    expect(store.documents).toEqual(before.documents);
    expect(store.layers).toEqual(before.layers);
    expect(store.kardex).toEqual(before.kardex);
    expect(store.balances).toEqual(before.balances);
    expect(store.outbox).toEqual(before.outbox);
    expect(store.counters).toEqual(before.counters);
  });
});

describe('reversing an exit (S21, S23)', () => {
  it('puts back exactly what each kardex row took, layer by layer', async () => {
    const fixtureOf = fixture();
    const { store, reversals, session } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p1');
    await receive(fixtureOf, warehouseId, '5', '10');
    await receive(fixtureOf, warehouseId, '5', '12');
    const exitId = await issue(fixtureOf, warehouseId, '7');

    expect(
      store.layers
        .filter((layer) => layer.productId === 'p1')
        .map((layer) => layer.quantityRemaining),
    ).toEqual(['0', '3']);

    const reversal = await reversals.reverse(session, exitId, { reason: 'Se anuló la salida' });

    // Exactly what the exit took, per layer, in FIFO order.
    expect(
      store.layers
        .filter((layer) => layer.productId === 'p1')
        .map((layer) => layer.quantityRemaining),
    ).toEqual(['5', '5']);
    const rows = store.kardex.filter((row) => row.documentId === reversal.id);
    // The layer rows of one line share the instant of the document, so the order the
    // kardex read returns them in is the row id's; what matters is each layer got back
    // exactly what the exit took from it.
    expect(
      rows
        .map((row) => [row.quantity, row.unitCost, row.currency])
        .sort((left, right) => String(left[1]).localeCompare(String(right[1]))),
    ).toEqual([
      ['5', '10', 'CUP'],
      ['2', '12', 'CUP'],
    ]);
    expect(rows.map((row) => row.layerId).sort()).toEqual(
      store.kardex
        .filter((row) => row.documentId === exitId)
        .map((row) => row.layerId)
        .sort(),
    );
    expect(store.balances[0]?.quantity).toBe('10.0000');
    expect(reversal.costs).toEqual([{ currency: 'CUP', amount: '74' }]);
  });

  it('restores the balance only for the uncovered part of the exit (S23)', async () => {
    const fixtureOf = fixture();
    const { store, reversals, session } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p1');
    store.settings.push({ businessId: fixtureOf.session.businessId, allowNegativeStock: true });
    await receive(fixtureOf, warehouseId, '5', '10');
    const exitId = await issue(fixtureOf, warehouseId, '8');
    expect(store.balances[0]?.quantity).toBe('-3.0000');

    const reversal = await reversals.reverse(session, exitId, { reason: 'Se anuló la salida' });

    expect(store.balances[0]?.quantity).toBe('5.0000');
    expect(
      store.layers
        .filter((layer) => layer.productId === 'p1')
        .map((layer) => layer.quantityRemaining),
    ).toEqual(['5']);
    const rows = store.kardex.filter((row) => row.documentId === reversal.id);
    // The uncovered row of the exit is mirrored as uncovered: it has no layer to name.
    expect(rows.map((row) => [row.quantity, row.layerId, row.uncovered])).toEqual([
      ['5', store.layers[0]?.id, false],
      ['3', null, true],
    ]);
  });
});

describe('the rules every reversal enforces (S21)', () => {
  it('refuses a second reversal of one document and writing nothing', async () => {
    const fixtureOf = fixture();
    const { store, reversals, session } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p1');
    const receiptId = await receive(fixtureOf, warehouseId);
    await reversals.reverse(session, receiptId, { reason: 'Llegó dañado' });
    const before = store.snapshot();

    await expect(
      reversals.reverse(session, receiptId, { reason: 'Otra vez' }),
    ).rejects.toBeInstanceOf(DocumentAlreadyReversedError);
    expect(store.documents).toEqual(before.documents);
    expect(store.kardex).toEqual(before.kardex);
    expect(store.counters).toEqual(before.counters);
  });

  it('refuses a reversal of a reversal', async () => {
    const fixtureOf = fixture();
    const { store, reversals, session } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p1');
    const receiptId = await receive(fixtureOf, warehouseId);
    const reversal = await reversals.reverse(session, receiptId, { reason: 'Llegó dañado' });
    const before = store.snapshot();

    await expect(
      reversals.reverse(session, reversal.id, { reason: 'Deshacer la corrección' }),
    ).rejects.toBeInstanceOf(ReversalOfReversalError);
    expect(store.documents).toEqual(before.documents);
  });

  it('answers a document of another business as missing and a draft as not posted', async () => {
    const fixtureOf = fixture();
    const { actors, store, reversals, session } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p1');
    const receiptId = await receive(fixtureOf, warehouseId);

    const otherSession = { userId: actors.otherOwner.id, businessId: actors.otherBusinessId };
    await expect(
      reversals.reverse(otherSession, receiptId, { reason: 'Llegó dañado' }),
    ).rejects.toBeInstanceOf(UnknownDocumentError);

    const document = store.documents.find((candidate) => candidate.id === receiptId);
    if (document === undefined) {
      throw new Error('el documento no existe en el almacén falso');
    }
    store.documents = store.documents.map((candidate) =>
      candidate.id === document.id ? { ...candidate, status: 'draft' } : candidate,
    );
    await expect(
      reversals.reverse(session, receiptId, { reason: 'Llegó dañado' }),
    ).rejects.toBeInstanceOf(DocumentNotPostedError);
  });

  it('requires the reason and refuses a cashier, changing nothing (S21, S24)', async () => {
    const fixtureOf = fixture();
    const { actors, store, reversals, session } = fixtureOf;
    const warehouseId = await seedWarehouse(fixtureOf);
    stockable(store, 'p1');
    const receiptId = await receive(fixtureOf, warehouseId);
    const before = store.snapshot();

    const failure = await reversals
      .reverse(session, receiptId, { reason: ' ' })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(InventoryValidationError);
    expect((failure as InventoryValidationError).field).toBe('reason');
    expect((failure as Error).message).toBe(INVENTORY_VALIDATION_MESSAGES.documentReasonRequired);

    actors.setRole(actors.owner.id, 'cashier');
    await expect(
      reversals.reverse(session, receiptId, { reason: 'Llegó dañado' }),
    ).rejects.toBeInstanceOf(InventoryForbiddenError);

    expect(store.documents).toEqual(before.documents);
    expect(store.kardex).toEqual(before.kardex);
    expect(store.balances).toEqual(before.balances);
    expect(store.outbox).toEqual(before.outbox);
  });
});
