import { normalizeInventoryUuid } from './inventory-id';

/**
 * The opaque cursor of the kardex and of the document list (S18, S21).
 *
 * Both lists are read newest first with a keyset over `(occurred_at, id)`, so the
 * cursor carries exactly that pair: the last row the caller received. The screen
 * sends it back unchanged and never builds or reads one, so its shape is not part
 * of the contract.
 *
 * It travels as base64url JSON instead of a visible pair for two reasons: the
 * screen cannot reorder it by accident, and a malformed value is refused here (the
 * endpoint answers 400) instead of reaching the query as a `500`. The pair is not a
 * secret: it names a row the caller already read.
 */
export interface KardexCursor {
  /** Instant of the last row of the page, ISO 8601 with timezone. */
  readonly occurredAt: string;
  readonly id: string;
}

interface CursorPayload {
  readonly o: string;
  readonly i: string;
}

/** The cursor of the last row of a page, ready to travel in `nextCursor`. */
export function encodeKardexCursor(cursor: KardexCursor): string {
  const payload: CursorPayload = { o: cursor.occurredAt, i: cursor.id };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

/**
 * Reads a cursor the client sent back.
 *
 * @returns the pair, or `undefined` when the value is not a cursor this API
 * produced. The caller answers 400: an unreadable cursor is a bad request, not an
 * empty page, because an empty page would look like the end of the list.
 */
export function decodeKardexCursor(value: string): KardexCursor | undefined {
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  } catch {
    return undefined;
  }
  if (typeof decoded !== 'object' || decoded === null) {
    return undefined;
  }
  const { o, i } = decoded as Record<string, unknown>;
  if (typeof o !== 'string' || typeof i !== 'string') {
    return undefined;
  }
  // An instant the server cannot read would come back as `NaN` in the query.
  if (Number.isNaN(Date.parse(o))) {
    return undefined;
  }
  const id = normalizeInventoryUuid(i);
  if (id === undefined) {
    return undefined;
  }
  return { occurredAt: new Date(o).toISOString(), id };
}
