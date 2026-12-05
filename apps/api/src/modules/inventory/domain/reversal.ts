import type { InventoryDocumentType } from '@mipyme-os/contracts';
import {
  DocumentAlreadyReversedError,
  DocumentNotPostedError,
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
