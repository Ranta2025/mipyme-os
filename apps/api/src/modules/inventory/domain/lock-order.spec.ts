import { describe, expect, it } from 'vitest';
import { compareStockKeys, stockLockOrder, type StockLockKey } from './lock-order';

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
