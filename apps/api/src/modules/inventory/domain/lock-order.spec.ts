import { describe, expect, it } from 'vitest';
import {
  compareStockKeys,
  compareStockLayers,
  stockLockOrder,
  type StockLockKey,
  type StockLayerLockRow,
} from './lock-order';

/**
 * The fixed lock order of S20.
 *
 * Every movement locks the stock balance rows it touches with
 * `SELECT … FOR UPDATE`, in one order: warehouse id, product id, variant id, all
 * ascending and a missing variant first. Two requests that need the same rows
 * therefore take them in the same direction and cannot deadlock, whichever order
 * the lines of a document arrived in.
 */

function key(
  warehouseId: string,
  productId: string,
  variantId: string | null = null,
): StockLockKey {
  return { warehouseId, productId, variantId };
}

describe('the lock order of stock keys (S20)', () => {
  it('orders by warehouse, then product, then variant', () => {
    expect(compareStockKeys(key('w1', 'p1'), key('w2', 'p1'))).toBeLessThan(0);
    expect(compareStockKeys(key('w1', 'p1'), key('w1', 'p2'))).toBeLessThan(0);
    expect(compareStockKeys(key('w1', 'p1', 'v1'), key('w1', 'p1', 'v2'))).toBeLessThan(0);
    expect(compareStockKeys(key('w1', 'p1', 'v1'), key('w1', 'p1', 'v1'))).toBe(0);
  });

  it('puts the product-level key before every variant of the product', () => {
    // A missing variant is the first key of its (warehouse, product), so both
    // orders agree on where it goes.
    expect(compareStockKeys(key('w1', 'p1', null), key('w1', 'p1', 'a'))).toBeLessThan(0);
    expect(compareStockKeys(key('w1', 'p1', 'a'), key('w1', 'p1', null))).toBeGreaterThan(0);
  });

  it('sorts a document line list before locking it', () => {
    const sorted = stockLockOrder([
      key('w2', 'p1', 'v1'),
      key('w1', 'p2'),
      key('w1', 'p1', 'v2'),
      key('w1', 'p1', null),
    ]);

    expect(sorted).toEqual([
      key('w1', 'p1', null),
      key('w1', 'p1', 'v2'),
      key('w1', 'p2'),
      key('w2', 'p1', 'v1'),
    ]);
  });

  it('locks each stock key once, even when the request repeats it', () => {
    const sorted = stockLockOrder([
      key('w1', 'p1', 'v1'),
      key('w1', 'p1', 'v1'),
      key('w1', 'p2'),
      key('w1', 'p2'),
    ]);

    expect(sorted).toEqual([key('w1', 'p1', 'v1'), key('w1', 'p2')]);
  });

  it('does not touch the list it was given', () => {
    const keys = [key('w2', 'p1'), key('w1', 'p1')];
    stockLockOrder(keys);

    expect(keys).toEqual([key('w2', 'p1'), key('w1', 'p1')]);
  });
});

/**
 * The one order of every layer lock (S20, S21).
 *
 * An exit locks the open layers of each of its keys and a reversal locks the layers of a
 * document, so both classes of writer take a multi-key document in the same direction:
 * the key of `compareStockKeys`, then the FIFO order of S19 inside the key.
 */
function layer(input: {
  readonly productId: string;
  readonly variantId: string | null;
  readonly receivedAt: string;
  readonly id: string;
}): StockLayerLockRow {
  return {
    warehouseId: 'w1',
    productId: input.productId,
    variantId: input.variantId,
    receivedAt: new Date(input.receivedAt),
    id: input.id,
  };
}

const layers: readonly StockLayerLockRow[] = [
  // The ids are in the opposite order of the keys on purpose: the plan was `id` order.
  layer({ productId: 'p2', variantId: 'v1', receivedAt: '2026-01-01T00:00:00Z', id: 'm1' }),
  layer({ productId: 'p1', variantId: 'v1', receivedAt: '2026-01-03T00:00:00Z', id: 'a2' }),
  layer({ productId: 'p1', variantId: null, receivedAt: '2026-01-02T00:00:00Z', id: 'z2' }),
  layer({ productId: 'p1', variantId: 'v1', receivedAt: '2026-01-02T00:00:00Z', id: 'a1' }),
  layer({ productId: 'p1', variantId: null, receivedAt: '2026-01-01T00:00:00Z', id: 'z1' }),
];

describe('the lock order of the layers (S20, S21)', () => {
  it('takes a multi-key document key by key and oldest first inside the key', () => {
    const ordered = [...layers].sort(compareStockLayers);

    expect(ordered.map((row) => row.id)).toEqual(['z1', 'z2', 'a1', 'a2', 'm1']);
  });

  it('puts the key before the receipt instant of another key', () => {
    // `m1` was received before every layer of `p1`, and still belongs to a later key.
    const newest = layer({
      productId: 'p1',
      variantId: null,
      receivedAt: '2026-02-01T00:00:00Z',
      id: 'z9',
    });
    expect(compareStockLayers(newest, layers[0] as StockLayerLockRow)).toBeLessThan(0);
  });

  it('uses the id to order the layers a receipt received at the same instant', () => {
    const first = layer({
      productId: 'p1',
      variantId: 'v1',
      receivedAt: '2026-01-01T00:00:00Z',
      id: 'b',
    });
    const second = layer({
      productId: 'p1',
      variantId: 'v1',
      receivedAt: '2026-01-01T00:00:00Z',
      id: 'a',
    });

    expect(compareStockLayers(first, second)).toBeGreaterThan(0);
    expect(compareStockLayers(first, first)).toBe(0);
  });
});
