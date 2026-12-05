import { describe, expect, it } from 'vitest';
import { INVENTORY_ERROR_MESSAGES, INVENTORY_VALIDATION_MESSAGES } from '@mipyme-os/contracts';
import {
  DocumentAlreadyReversedError,
  DocumentNotPostedError,
  ReversalLayersConsumedError,
  ReversalOfReversalError,
} from './inventory-errors';
import {
  assertEntryLayersIntact,
  assertReversible,
  reducedRemaining,
  restoredRemaining,
  type ReversibleDocument,
} from './reversal';
import { signedQuantity } from './document';
import { requireDocumentReason } from './inventory-values';

/**
 * Rules of a reversal (S21): a mistake is corrected by the inverse document, and a
 * document is corrected at most once.
 */

function posted(overrides: Partial<ReversibleDocument> = {}): ReversibleDocument {
  return {
    id: 'd1',
    type: 'receipt',
    status: 'posted',
    reversesDocumentId: null,
    isReversed: false,
    ...overrides,
  };
}

describe('reversing a document (S21)', () => {
  it('accepts a posted document that was never reversed', () => {
    for (const type of ['receipt', 'adjustment_in', 'adjustment_out', 'issue'] as const) {
      expect(() => assertReversible(posted({ type })), type).not.toThrow();
    }
  });

  it('refuses a document that is not posted', () => {
    // `posted` is the only status today; the rule keeps a future draft from being
    // reversed before it moved stock.
    expect(() => assertReversible(posted({ status: 'draft' }))).toThrow(DocumentNotPostedError);
    expect(() => assertReversible(posted({ status: 'draft' }))).toThrow(
      INVENTORY_ERROR_MESSAGES.documentNotPosted,
    );
  });

  it('refuses a document that was already reversed', () => {
    expect(() => assertReversible(posted({ isReversed: true }))).toThrow(
      DocumentAlreadyReversedError,
    );
    expect(() => assertReversible(posted({ isReversed: true }))).toThrow(
      INVENTORY_ERROR_MESSAGES.documentAlreadyReversed,
    );
  });

  it('refuses reversing a reversal, so the history keeps one correction per document', () => {
    const reversal = posted({ id: 'r1', type: 'reversal', reversesDocumentId: 'd1' });

    expect(() => assertReversible(reversal)).toThrow(ReversalOfReversalError);
    expect(() => assertReversible(reversal)).toThrow(INVENTORY_ERROR_MESSAGES.reversalOfReversal);
    // A reversal that is (impossibly) also marked as reversed still answers the
    // categorical rule first.
    expect(() => assertReversible({ ...reversal, isReversed: true })).toThrow(
      ReversalOfReversalError,
    );
  });
});

describe('the layers and the sign of a reversal (S19, S21)', () => {
  it('accepts the layers of an entry nothing consumed yet', () => {
    expect(() =>
      assertEntryLayersIntact([
        { id: 'l1', quantityReceived: '5', quantityRemaining: '5' },
        { id: 'l2', quantityReceived: '2.5', quantityRemaining: '2.5000' },
      ]),
    ).not.toThrow();
  });

  it('refuses an entry whose layer a later exit consumed', () => {
    expect(() =>
      assertEntryLayersIntact([{ id: 'l1', quantityReceived: '5', quantityRemaining: '3' }]),
    ).toThrow(ReversalLayersConsumedError);
    expect(() =>
      assertEntryLayersIntact([{ id: 'l1', quantityReceived: '5', quantityRemaining: '0' }]),
    ).toThrow(INVENTORY_ERROR_MESSAGES.reversalLayersConsumed);
  });

  it('moves a remainder down and back without losing a digit', () => {
    expect(reducedRemaining('5.0000', '2')).toBe('3');
    expect(reducedRemaining('0.3', '0.1')).toBe('0.2');
    expect(restoredRemaining({ quantityReceived: '5', quantityRemaining: '2' }, '3')).toBe('5');
    expect(restoredRemaining({ quantityReceived: '1', quantityRemaining: '0.7' }, '0.3')).toBe('1');
  });

  it('refuses a remainder below zero or above what the layer received', () => {
    // The check constraints of the migration; a value they would reject is a wiring error.
    expect(() => reducedRemaining('1', '2')).toThrow(/no tiene la cantidad/u);
    expect(() => restoredRemaining({ quantityReceived: '1', quantityRemaining: '1' }, '1')).toThrow(
      /más cantidad/u,
    );
  });

  it('gives the mirrored quantity the sign of the reversal (S21)', () => {
    expect(signedQuantity(-1, '7')).toBe('-7');
    expect(signedQuantity(1, '7.5')).toBe('7.5');
  });

  it('requires the reason of a reversal next to the field (S21)', () => {
    expect(requireDocumentReason('Se anuló la salida')).toBe('Se anuló la salida');
    expect(() => requireDocumentReason(null)).toThrow(
      INVENTORY_VALIDATION_MESSAGES.documentReasonRequired,
    );
  });
});
