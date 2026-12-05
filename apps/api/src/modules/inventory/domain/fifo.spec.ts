import { describe, expect, it } from 'vitest';
import { INVENTORY_ERROR_MESSAGES, INVENTORY_VALIDATION_MESSAGES } from '@mipyme-os/contracts';
import { consumeLayers, type StockLayer } from './fifo';

/**
 * FIFO consumption of the layers of one stock key (S3, S19).
 *
 * A pure function: it receives the layers the repository read under the lock and
 * the quantity an exit needs, and it says which layer contributes how much, what
 * the exit costs per currency, and which part no layer covered (S23). No lock, no
 * clock, no database — the concurrency proof of S20 belongs to T18's use case.
 */

function layer(overrides: Partial<StockLayer> = {}): StockLayer {
  return {
    id: 'l1',
    receivedAt: '2026-12-01T09:00:00.000Z',
    quantityRemaining: '5',
    unitCost: '1',
    currency: 'CUP',
    ...overrides,
  };
}

describe('FIFO consumption (S19)', () => {
  it('consumes exactly one layer when the quantity matches its remainder', () => {
    // The boundary of S19: the layer ends at zero and keeps its row for history.
    const result = consumeLayers([layer({ quantityRemaining: '10' })], '10');

    expect(result.consumptions).toEqual([
      { layerId: 'l1', quantity: '10', unitCost: '1', currency: 'CUP' },
    ]);
    expect(result.totalCost).toEqual([{ currency: 'CUP', amount: '10' }]);
    expect(result.uncoveredQuantity).toBe('0');
    expect(result.uncoveredCost).toEqual([]);
  });

  it('consumes the oldest layer first and then the next one', () => {
    const result = consumeLayers(
      [
        layer({
          id: 'l1',
          receivedAt: '2026-12-01T09:00:00.000Z',
          quantityRemaining: '5',
          unitCost: '1',
        }),
        layer({
          id: 'l2',
          receivedAt: '2026-12-02T09:00:00.000Z',
          quantityRemaining: '5',
          unitCost: '2',
        }),
      ],
      '7',
    );

    expect(result.consumptions).toEqual([
      { layerId: 'l1', quantity: '5', unitCost: '1', currency: 'CUP' },
      { layerId: 'l2', quantity: '2', unitCost: '2', currency: 'CUP' },
    ]);
    // What the exit cost: 5 × 1 + 2 × 2.
    expect(result.totalCost).toEqual([{ currency: 'CUP', amount: '9' }]);
    expect(result.uncoveredQuantity).toBe('0');
  });

  it('orders the layers itself, by received instant and then by id', () => {
    // The repository may return them in any order; S19 fixes the order.
    const result = consumeLayers(
      [
        layer({
          id: 'b',
          receivedAt: '2026-12-02T09:00:00.000Z',
          quantityRemaining: '1',
          unitCost: '2',
        }),
        layer({
          id: 'z',
          receivedAt: '2026-12-01T09:00:00.000Z',
          quantityRemaining: '1',
          unitCost: '3',
        }),
        layer({
          id: 'a',
          receivedAt: '2026-12-01T09:00:00.000Z',
          quantityRemaining: '1',
          unitCost: '4',
        }),
      ],
      '2',
    );

    // The same instant is broken by id ascending: `a` before `z`.
    expect(result.consumptions.map((consumption) => consumption.layerId)).toEqual(['a', 'z']);
    expect(result.totalCost).toEqual([{ currency: 'CUP', amount: '7' }]);
  });

  it('reports the cost of each currency separately and never adds them (S19)', () => {
    const result = consumeLayers(
      [
        layer({
          id: 'l1',
          receivedAt: '2026-12-01T09:00:00.000Z',
          quantityRemaining: '5',
          unitCost: '1',
          currency: 'CUP',
        }),
        layer({
          id: 'l2',
          receivedAt: '2026-12-02T09:00:00.000Z',
          quantityRemaining: '5',
          unitCost: '2',
          currency: 'USD',
        }),
      ],
      '6',
    );

    expect(result.consumptions).toEqual([
      { layerId: 'l1', quantity: '5', unitCost: '1', currency: 'CUP' },
      { layerId: 'l2', quantity: '1', unitCost: '2', currency: 'USD' },
    ]);
    // Two amounts in two currencies: adding 5 CUP to 2 USD would be nonsense.
    expect(result.totalCost).toEqual([
      { currency: 'CUP', amount: '5' },
      { currency: 'USD', amount: '2' },
    ]);
  });

  it('values the uncovered remainder at the most recent layer cost (S23)', () => {
    const result = consumeLayers(
      [
        layer({
          id: 'l1',
          receivedAt: '2026-12-01T09:00:00.000Z',
          quantityRemaining: '5',
          unitCost: '10',
          currency: 'CUP',
        }),
        layer({
          id: 'l2',
          receivedAt: '2026-12-02T09:00:00.000Z',
          quantityRemaining: '1',
          unitCost: '12.5',
          currency: 'CUP',
        }),
      ],
      '8',
    );

    expect(result.uncoveredQuantity).toBe('2');
    // The latest layer of the key is `l2`, so 2 × 12.5 is what the remainder is
    // worth until a receipt reconciles it (I2).
    expect(result.uncoveredUnitCost).toBe('12.5');
    expect(result.uncoveredCurrency).toBe('CUP');
    expect(result.uncoveredCost).toEqual([{ currency: 'CUP', amount: '25' }]);
    expect(result.totalCost).toEqual([{ currency: 'CUP', amount: '62.5' }]);
  });

  it('leaves the uncovered remainder at zero when the key has no layer at all (S23)', () => {
    const result = consumeLayers([], '3');

    expect(result.consumptions).toEqual([]);
    expect(result.totalCost).toEqual([]);
    expect(result.uncoveredQuantity).toBe('3');
    expect(result.uncoveredUnitCost).toBe('0');
    // No layer, no currency: the row is a zero with no currency to report.
    expect(result.uncoveredCurrency).toBeNull();
    expect(result.uncoveredCost).toEqual([]);
  });

  it('ignores a layer whose remainder is already zero', () => {
    const result = consumeLayers(
      [
        layer({ id: 'empty', quantityRemaining: '0.0000', unitCost: '99' }),
        layer({
          id: 'l2',
          receivedAt: '2026-12-02T09:00:00.000Z',
          quantityRemaining: '4',
          unitCost: '2',
        }),
      ],
      '2',
    );

    expect(result.consumptions).toEqual([
      { layerId: 'l2', quantity: '2', unitCost: '2', currency: 'CUP' },
    ]);
  });

  it('never consumes more than a layer holds, so the sum is the requested quantity', () => {
    const result = consumeLayers(
      [
        layer({ id: 'l1', quantityRemaining: '1.5', unitCost: '10' }),
        layer({
          id: 'l2',
          receivedAt: '2026-12-02T09:00:00.000Z',
          quantityRemaining: '2.25',
          unitCost: '20',
        }),
      ],
      '3.75',
    );

    expect(result.consumptions).toEqual([
      { layerId: 'l1', quantity: '1.5', unitCost: '10', currency: 'CUP' },
      { layerId: 'l2', quantity: '2.25', unitCost: '20', currency: 'CUP' },
    ]);
    // 15 + 45 exactly; a `number` would have rounded 2.25 × 20 here.
    expect(result.totalCost).toEqual([{ currency: 'CUP', amount: '60' }]);
    expect(result.uncoveredQuantity).toBe('0');
  });

  it('keeps 40 digits of precision, never the 20 of the base class (S6, S19)', () => {
    // A high-precision product: 12345.6789 × 1234.12345678 keeps every digit and
    // serializes as a plain decimal string, never `e` notation.
    const high = consumeLayers(
      [layer({ id: 'l1', quantityRemaining: '12345.6789', unitCost: '1234.12345678' })],
      '12345.6789',
    );
    expect(high.totalCost).toEqual([{ currency: 'CUP', amount: '15236091.920363907942' }]);

    // A tiny product: 0.001 × 0.0001 is `1e-7` in a base `Decimal`, and the kardex
    // column would not read it.
    const tiny = consumeLayers(
      [layer({ id: 'l1', quantityRemaining: '0.001', unitCost: '0.0001' })],
      '0.001',
    );
    expect(tiny.totalCost).toEqual([{ currency: 'CUP', amount: '0.0000001' }]);
  });

  it('refuses a quantity of zero or less, and a number instead of a decimal string', () => {
    for (const quantity of ['0', '-1']) {
      expect(() => consumeLayers([layer()], quantity), quantity).toThrow(
        INVENTORY_ERROR_MESSAGES.quantityNotPositive,
      );
    }
    expect(() => consumeLayers([layer()], 1)).toThrow(
      INVENTORY_VALIDATION_MESSAGES.quantityInvalid,
    );
    expect(() => consumeLayers([layer()], '1.00001')).toThrow(
      INVENTORY_VALIDATION_MESSAGES.quantityScale,
    );
  });
});
