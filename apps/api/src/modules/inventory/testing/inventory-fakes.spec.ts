import { describe, expect, it } from 'vitest';
import type { StockLayerRow } from '../application/ports/stock-layer.repository';
import { FakeInventoryStore, FakeStockLayerRepository } from './inventory-fakes.test-support';

/**
 * The one order of every layer lock (S20).
 *
 * An exit locks the open layers of each of its keys and a reversal locks the layers of a
 * document, so both classes of writer must take the layers of a multi-line, multi-key
 * document in the same direction: the stock key first (warehouse, product, variant, a
 * missing variant first) and the FIFO order of S19 inside each key. The fake pins the
 * order the PostgreSQL adapter writes in its `order by`, so a use case spec reading the
 * fake sees exactly what the database returns.
 *
 * The ids are on purpose in the opposite order of the keys, so the `id` order the two
 * class helpers used to take is not what the assertion accepts.
 */
function layer(input: {
  readonly id: string;
  readonly productId: string;
  readonly variantId: string | null;
  readonly receivedAt: string;
}): StockLayerRow {
  return {
    id: input.id,
    businessId: 'biz',
    warehouseId: 'w1',
    productId: input.productId,
    variantId: input.variantId,
    documentId: 'doc-1',
    receivedAt: new Date(input.receivedAt),
    quantityReceived: '5',
    quantityRemaining: '5',
    unitCost: '10',
    currency: 'CUP',
  };
}

/** Three keys of one warehouse, two of them carrying two layers each. */
function store(): FakeInventoryStore {
  const store = new FakeInventoryStore();
  store.layers.push(
    // Listed out of order on purpose: a missing variant sorts before every variant of the
    // product, and the receipt instant sorts inside the key.
    layer({ id: 'm1', productId: 'p2', variantId: 'v1', receivedAt: '2026-01-01T00:00:00Z' }),
    layer({ id: 'a2', productId: 'p1', variantId: 'v1', receivedAt: '2026-01-03T00:00:00Z' }),
    layer({ id: 'z2', productId: 'p1', variantId: null, receivedAt: '2026-01-02T00:00:00Z' }),
    layer({ id: 'a1', productId: 'p1', variantId: 'v1', receivedAt: '2026-01-02T00:00:00Z' }),
    layer({ id: 'z1', productId: 'p1', variantId: null, receivedAt: '2026-01-01T00:00:00Z' }),
  );
  return store;
}

const keyMajorThenFifo = ['z1', 'z2', 'a1', 'a2', 'm1'];

describe('the layer lock order of the fake repository (S19, S20)', () => {
  it('lists one key oldest first, which is the FIFO order of the exit', async () => {
    const layers = new FakeStockLayerRepository(store());

    const open = await layers.lockOpenByKey({
      businessId: 'biz',
      warehouseId: 'w1',
      productId: 'p1',
      variantId: null,
    });

    expect(open.map((row) => row.id)).toEqual(['z1', 'z2']);
  });

  it('lists the layers of a document key by key and oldest first, never by id alone', async () => {
    const layers = new FakeStockLayerRepository(store());

    const own = await layers.lockByDocument('doc-1', 'biz');

    expect(own.map((row) => row.id)).toEqual(keyMajorThenFifo);
  });

  it('lists the layers named by id in the very same order', async () => {
    const layers = new FakeStockLayerRepository(store());

    const named = await layers.lockByIds('biz', ['m1', 'a2', 'z1', 'a1', 'z2']);

    expect(named.map((row) => row.id)).toEqual(keyMajorThenFifo);
  });
});
