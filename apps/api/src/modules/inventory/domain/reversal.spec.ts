import { describe, expect, it } from 'vitest';
import { INVENTORY_ERROR_MESSAGES } from '@mipyme-os/contracts';
import {
  DocumentAlreadyReversedError,
  DocumentNotPostedError,
  ReversalOfReversalError,
} from './inventory-errors';
import { assertReversible, type ReversibleDocument } from './reversal';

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
