import { describe, expect, it } from 'vitest';
import {
  FakeInventoryActorRepository,
  FakeKardexRepository,
  FakeStockBalanceRepository,
  FakeStockLayerRepository,
  FakeUnitOfWork,
  actorFixture,
} from '../testing/inventory-fakes.test-support';
import { StockReadService } from './stock-read.service';
import { decodeKardexCursor } from '../domain/kardex-cursor';

/**
 * The stock reads of the business (S18, S19).
 *
 * Balances come one row per stock key, filtered and ordered; the kardex comes newest
 * first with a bounded page and an opaque cursor, filtered by the stock key or by one
 * document; the layers come oldest first and only with something left. Every role reads
 * them, and a user that is gone answers 401.
 */
function fixture() {
  const actors = actorFixture();
  const store = actors.store;
  const service = new StockReadService({
    unitOfWork: new FakeUnitOfWork(store),
    actors: new FakeInventoryActorRepository(store),
    balances: new FakeStockBalanceRepository(store),
    kardex: new FakeKardexRepository(store),
    layers: new FakeStockLayerRepository(store),
  });
  const session = { userId: actors.owner.id, businessId: actors.businessId };
  const warehouseId = 'w1';
  store.documents.push({
    id: 'd1',
    businessId: actors.businessId,
    type: 'receipt',
    number: 1,
    warehouseId,
    reason: null,
    actorUserId: actors.owner.id,
    occurredAt: new Date('2026-12-04T09:00:00.000Z'),
    status: 'posted',
    reversesDocumentId: null,
    lineCount: 2,
  });
  store.balances.push(
    {
      id: 'b2',
      businessId: actors.businessId,
      warehouseId,
      productId: 'p2',
      variantId: null,
      quantity: '3.0000',
      updatedAt: new Date('2026-12-04T09:30:00.000Z'),
    },
    {
      id: 'b1',
      businessId: actors.businessId,
      warehouseId,
      productId: 'p1',
      variantId: 'v1',
      quantity: '5.0000',
      updatedAt: new Date('2026-12-04T09:00:00.000Z'),
    },
    {
      id: 'b3',
      businessId: actors.businessId,
      warehouseId: 'w2',
      productId: 'p1',
      variantId: null,
      quantity: '1.0000',
      updatedAt: new Date('2026-12-04T09:00:00.000Z'),
    },
  );
  store.layers.push(
    {
      id: 'l2',
      businessId: actors.businessId,
      warehouseId,
      productId: 'p1',
      variantId: 'v1',
      documentId: 'd1',
      receivedAt: new Date('2026-12-02T09:00:00.000Z'),
      quantityReceived: '2.0000',
      quantityRemaining: '2.0000',
      unitCost: '10.00000000',
      currency: 'CUP',
    },
    {
      id: 'l1',
      businessId: actors.businessId,
      warehouseId,
      productId: 'p1',
      variantId: 'v1',
      documentId: 'd1',
      receivedAt: new Date('2026-12-01T09:00:00.000Z'),
      quantityReceived: '5.0000',
      quantityRemaining: '0.0000',
      unitCost: '9.00000000',
      currency: 'CUP',
    },
  );
  for (const [index, instant] of [
    '2026-12-01T09:00:00.000Z',
    '2026-12-02T09:00:00.000Z',
    '2026-12-03T09:00:00.000Z',
  ].entries()) {
    store.kardex.push({
      id: `00000000-0000-4000-8000-00000000000${index + 1}`,
      warehouseId,
      productId: 'p1',
      variantId: 'v1',
      documentId: 'd1',
      documentType: 'receipt',
      lineNumber: index + 1,
      quantity: '1.0000',
      unitCost: '10.00000000',
      currency: 'CUP',
      layerId: 'l2',
      uncovered: false,
      actorUserId: actors.owner.id,
      occurredAt: new Date(instant),
    });
  }
  return { actors, store, service, session, warehouseId };
}

describe('reading the balances (S18)', () => {
  it('returns the exact decimals and filters by the stock key', async () => {
    const { service, session, warehouseId } = fixture();

    const all = await service.balances(session, { limit: 10 });
    expect(all.balances).toHaveLength(3);
    expect(all.balances[0]).toMatchObject({
      warehouseId,
      productId: 'p1',
      variantId: 'v1',
      quantity: '5',
      updatedAt: '2026-12-04T09:00:00.000Z',
    });

    const ofProduct = await service.balances(session, { productId: 'p1', limit: 10 });
    expect(ofProduct.balances.map((balance) => balance.variantId)).toEqual(['v1', null]);
    const ofVariant = await service.balances(session, {
      productId: 'p1',
      variantId: 'v1',
      warehouseId,
      limit: 10,
    });
    expect(ofVariant.balances).toHaveLength(1);
  });

  it('bounds the page', async () => {
    const { service, session } = fixture();
    expect((await service.balances(session, { limit: 2 })).balances).toHaveLength(2);
  });
});

describe('reading the kardex (S18)', () => {
  it('returns the newest first with the fields of the contract', async () => {
    const { service, session, warehouseId } = fixture();

    const page = await service.kardex(session, { limit: 10 });
    expect(page.entries.map((entry) => entry.id)).toEqual([
      '00000000-0000-4000-8000-000000000003',
      '00000000-0000-4000-8000-000000000002',
      '00000000-0000-4000-8000-000000000001',
    ]);
    expect(page.entries[0]).toMatchObject({
      warehouseId,
      productId: 'p1',
      variantId: 'v1',
      documentId: 'd1',
      documentType: 'receipt',
      lineNumber: 3,
      quantity: '1',
      unitCost: '10',
      currency: 'CUP',
      layerId: 'l2',
      uncovered: false,
      occurredAt: '2026-12-03T09:00:00.000Z',
    });
    expect(page.nextCursor).toBeNull();
  });

  it('pages with the opaque cursor of the last row and filters by document', async () => {
    const { service, session } = fixture();

    const first = await service.kardex(session, { limit: 2 });
    expect(first.entries).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();

    const second = await service.kardex(session, {
      limit: 2,
      cursor: decode(first.nextCursor ?? ''),
    });
    expect(second.entries.map((entry) => entry.id)).toEqual([
      '00000000-0000-4000-8000-000000000001',
    ]);

    const ofDocument = await service.kardex(session, { documentId: 'd1', limit: 10 });
    expect(ofDocument.entries).toHaveLength(3);
    const ofNothing = await service.kardex(session, { documentId: 'd9', limit: 10 });
    expect(ofNothing.entries).toEqual([]);
  });
});

describe('reading the layers (S19)', () => {
  it('returns them oldest first and leaves the empty ones out', async () => {
    const { service, session, warehouseId } = fixture();

    const layers = await service.layers(session, {
      warehouseId,
      productId: 'p1',
      variantId: 'v1',
      limit: 10,
    });
    expect(layers.layers.map((layer) => layer.id)).toEqual(['l2']);
    expect(layers.layers[0]).toMatchObject({
      quantityReceived: '2',
      quantityRemaining: '2',
      unitCost: '10',
      currency: 'CUP',
      documentId: 'd1',
    });
  });
});

describe('who may read the stock (S24)', () => {
  it('lets every role read and answers 401 for a user that is gone', async () => {
    const { actors, service, session } = fixture();
    for (const role of ['admin', 'cashier', 'warehouse'] as const) {
      actors.setRole(actors.owner.id, role);
      expect((await service.kardex(session, { limit: 1 })).entries).toHaveLength(1);
    }
    actors.setActive(actors.owner.id, false);
    await expect(service.balances(session, { limit: 1 })).rejects.toThrow(/iniciar sesión/u);
  });
});

/** The cursor the API sent, read back the way the query parser does. */
function decode(value: string): { occurredAt: string; id: string } {
  const cursor = decodeKardexCursor(value);
  if (cursor === undefined) {
    throw new Error('la API devolvió un cursor que no se puede leer');
  }
  return cursor;
}
