import Decimal from 'decimal.js';
import type { InventoryDocumentType } from '@mipyme-os/contracts';
import {
  DocumentAlreadyReversedError,
  DocumentNotPostedError,
  ReversalLayersConsumedError,
  ReversalOfReversalError,
} from './inventory-errors';

/**
 * Rules of a reversal (S21).
 *
 * A document is never edited: a mistake is corrected by the inverse document, which
 * references the original. Two rules keep the history readable from the database
 * alone — the partial unique index on `reverses_document_id` refuses a second
 * reversal of the same document, and this function refuses it before the insert —
 * and a third keeps the chain one link long: a reversal is never reversed, so a
 * mistake in a mistake is a new document of the opposite type.
 */
export interface ReversibleDocument {
  readonly id: string;
  readonly type: InventoryDocumentType;
  /**
   * The status the row holds. `posted` is the only one the schema allows today
   * (S21), and the rule keeps a future status from being reversed by accident.
   */
  readonly status: string;
  /** The document this one reverses; `null` for every document but a reversal. */
  readonly reversesDocumentId: string | null;
  /** Whether another posted document already reverses this one. */
  readonly isReversed: boolean;
}

/**
 * Refuses a document that cannot be reversed (S21).
 *
 * @throws DocumentNotPostedError when the document is not posted.
 * @throws ReversalOfReversalError when the document is itself a reversal.
 * @throws DocumentAlreadyReversedError when another document already reverses it.
 */
export function assertReversible(document: ReversibleDocument): void {
  if (document.status !== 'posted') {
    throw new DocumentNotPostedError();
  }
  // The categorical rule first: a reversal never enters the reversal chain.
  if (document.type === 'reversal' || document.reversesDocumentId !== null) {
    throw new ReversalOfReversalError();
  }
  if (document.isReversed) {
    throw new DocumentAlreadyReversedError();
  }
}

/** Precision of decision 0001: 40 significant digits, never exponential notation. */
const DECIMAL = Decimal.clone({ precision: 40, toExpPos: 1e9, toExpNeg: -1e9 });

/** One layer a document created, as the repository read it under the lock (S19). */
export interface ReversibleLayer {
  readonly id: string;
  readonly quantityReceived: string;
  readonly quantityRemaining: string;
}

/**
 * Refuses to reverse an entry whose layers moved after it was posted (S21).
 *
 * The inverse of a receipt must take back exactly what the receipt put in. Once an
 * exit consumed part of one of its layers, the reversal would remove stock a later
 * document already took; the correction then has to be a new document of the
 * opposite type, not the reversal of the receipt.
 *
 * @throws ReversalLayersConsumedError when any layer is no longer whole.
 */
export function assertEntryLayersIntact(layers: readonly ReversibleLayer[]): void {
  for (const layer of layers) {
    if (!new DECIMAL(layer.quantityRemaining).eq(new DECIMAL(layer.quantityReceived))) {
      throw new ReversalLayersConsumedError();
    }
  }
}

/**
 * The remainder of a layer after taking `taken` out of it, exact and never below
 * zero.
 *
 * `INVENTORY_LAYER_QUANTITY_REMAINING_CHECK` refuses a negative remainder, so a
 * value this function would not accept is a wiring error, not a request a person
 * sent: the balance lock of S20 already serialised the writers of the key.
 */
export function reducedRemaining(remaining: string, taken: string): string {
  const next = new DECIMAL(remaining).minus(new DECIMAL(taken));
  if (next.isNegative()) {
    throw new Error('La capa no tiene la cantidad que la salida intenta consumir.');
  }
  return next.toString();
}

/**
 * The remainder of a layer after putting `restored` back into it (S21).
 *
 * Restoring what an exit consumed can never exceed what the layer received: the
 * exit took exactly that quantity out of it, and every other movement only reduces
 * the remainder.
 */
export function restoredRemaining(
  layer: { readonly quantityReceived: string; readonly quantityRemaining: string },
  restored: string,
): string {
  const next = new DECIMAL(layer.quantityRemaining).plus(new DECIMAL(restored));
  if (next.gt(new DECIMAL(layer.quantityReceived))) {
    throw new Error(
      'La capa recibiría más cantidad de la que entró: revisa el kardex del documento.',
    );
  }
  return next.toString();
}
