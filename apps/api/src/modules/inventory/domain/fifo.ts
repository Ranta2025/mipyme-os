import Decimal from 'decimal.js';
import { assertPositiveQuantity } from './inventory-values';

/**
 * FIFO consumption of the cost layers of one stock key (S3, S19).
 *
 * The rule of the plan is "PEPS / FIFO por lote": every entry creates a cost layer,
 * an exit consumes the oldest layer first, and the cost of the exit is the cost of
 * the layers it consumed. This module is that rule as a pure function — it receives
 * the layers the repository read under the lock and the quantity the document line
 * needs, and it states what each layer contributes, what the exit costs **per
 * currency**, and which part no layer covered (S23).
 *
 * The function is deliberately free of locks, clock and I/O: two concurrent exits
 * of S20 are safe because each of them reads the layers under the balance lock and
 * writes back the remainders it consumed, and the arithmetic that decides the split
 * is the one proven here.
 */

const DECIMAL = Decimal.clone({ precision: 40, toExpPos: 1e9, toExpNeg: -1e9 });

/** One open layer of a stock key, as the repository read it (S19). */
export interface StockLayer {
  readonly id: string;
  /** Instant the layer was received, ISO 8601 with timezone; the FIFO order starts here. */
  readonly receivedAt: string;
  /** Exact decimal string, greater than or equal to zero. */
  readonly quantityRemaining: string;
  /** Exact decimal string, greater than or equal to zero. */
  readonly unitCost: string;
  /** One of the kernel currencies; a layer keeps its own and it is never converted. */
  readonly currency: string;
}

/** What one layer contributes to an exit (S19). */
export interface LayerConsumption {
  readonly layerId: string;
  /** Exact decimal string greater than zero, never more than the layer holds. */
  readonly quantity: string;
  /** The cost of the layer, so the kardex row can keep it (S18, S19). */
  readonly unitCost: string;
  readonly currency: string;
}

/** An amount in one currency. Costs of different currencies are never added together. */
export interface CurrencyAmount {
  readonly currency: string;
  /** Exact decimal string. */
  readonly amount: string;
}

/** The result of consuming layers for one exit (S19, S23). */
export interface FifoConsumption {
  /** One entry per layer the exit used, oldest first, with what it took from each. */
  readonly consumptions: readonly LayerConsumption[];
  /** Total cost of the covered part, **per currency** (S19). */
  readonly totalCost: readonly CurrencyAmount[];
  /** Part of the exit no layer covered; `'0'` when the layers sufficed. */
  readonly uncoveredQuantity: string;
  /**
   * Unit cost the uncovered part is valued at: the cost of the most recent layer of
   * the key, or `'0'` when there is none or nothing is uncovered (S23).
   */
  readonly uncoveredUnitCost: string;
  /** Currency of that valuation; `null` when nothing is uncovered or there is no layer. */
  readonly uncoveredCurrency: string | null;
  /** Cost of the uncovered part, per currency; empty when nothing is uncovered. */
  readonly uncoveredCost: readonly CurrencyAmount[];
}

/**
 * Compares two instants written as ISO 8601 strings. `Date.parse` understands the
 * offset, which a plain string comparison of `Z` and `+02:00` values would not.
 */
function compareInstants(left: string, right: string): number {
  return Date.parse(left) - Date.parse(right);
}

/** S19: the order is `received_at` and then `id`, both ascending. */
function compareLayers(left: StockLayer, right: StockLayer): number {
  const instant = compareInstants(left.receivedAt, right.receivedAt);
  if (instant !== 0) {
    return instant;
  }
  if (left.id === right.id) {
    return 0;
  }
  return left.id < right.id ? -1 : 1;
}

/** Adds `amount` to the bucket of its currency, keeping the order of first appearance. */
function addToCurrency(totals: Map<string, Decimal>, currency: string, amount: Decimal): void {
  const current = totals.get(currency);
  totals.set(currency, current === undefined ? amount : current.plus(amount));
}

function toCurrencyAmounts(totals: Map<string, Decimal>): readonly CurrencyAmount[] {
  return [...totals].map(([currency, amount]) => ({ currency, amount: amount.toString() }));
}

/**
 * Consumes `quantity` from `layers`, oldest first (S3, S19).
 *
 * The layers may arrive in any order and with layers at zero: the function orders
 * them by `received_at` then `id`, skips the ones with nothing left, and never takes
 * more from a layer than it holds. The caller persists the subtractive remainders
 * under the balance lock of S20 and writes one kardex row per consumption.
 *
 * @throws InventoryValidationError when the quantity is not an exact decimal
 *   greater than zero with at most 4 decimal places (S18, S21).
 */
export function consumeLayers(layers: readonly StockLayer[], quantity: unknown): FifoConsumption {
  const requested = new DECIMAL(assertPositiveQuantity(quantity));
  const ordered = [...layers].sort(compareLayers);

  const consumptions: LayerConsumption[] = [];
  const totalCost = new Map<string, Decimal>();
  let missing = requested;

  for (const layer of ordered) {
    if (!missing.gt(0)) {
      break;
    }
    const available = new DECIMAL(layer.quantityRemaining);
    if (!available.gt(0)) {
      continue;
    }

    // The 40-digit clone, never the base class: `Decimal.min` would answer a
    // value of the default 20-digit precision.
    const taken = DECIMAL.min(available, missing);
    missing = missing.minus(taken);
    consumptions.push({
      layerId: layer.id,
      quantity: taken.toString(),
      unitCost: new DECIMAL(layer.unitCost).toString(),
      currency: layer.currency,
    });
    addToCurrency(totalCost, layer.currency, taken.times(new DECIMAL(layer.unitCost)));
  }

  const latest = ordered.at(-1);
  const uncovered = missing.gt(0);
  // S23: the uncovered part is valued at the most recent layer of the key, or zero
  // when the key has none; nothing is uncovered unless something is missing.
  const uncoveredUnitCost =
    uncovered && latest !== undefined ? new DECIMAL(latest.unitCost) : new DECIMAL(0);
  const uncoveredCurrency = uncovered && latest !== undefined ? latest.currency : null;
  const uncoveredCost: readonly CurrencyAmount[] =
    uncovered && latest !== undefined
      ? [{ currency: latest.currency, amount: missing.times(uncoveredUnitCost).toString() }]
      : [];

  return {
    consumptions,
    totalCost: toCurrencyAmounts(totalCost),
    uncoveredQuantity: missing.toString(),
    uncoveredUnitCost: uncoveredUnitCost.toString(),
    uncoveredCurrency,
    uncoveredCost,
  };
}
