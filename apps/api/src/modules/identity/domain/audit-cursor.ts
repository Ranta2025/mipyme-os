import { normalizeUuidValue } from './uuid';

/**
 * The opaque cursor of the audit page (S40).
 *
 * The page is read newest first with a keyset: `(occurred_at, id)` of the last
 * row the caller received, compared against the next rows. That exact pair is
 * what the cursor carries; the screen sends it back unchanged and never builds
 * or reads one, so its shape is not part of the contract.
 *
 * It is encoded as base64url JSON instead of a visible pair for two reasons: the
 * screen cannot accidentally parse and reorder it, and a malformed value is
 * refused here (the endpoint answers 400) instead of reaching the query as a
 * `500`. The pair is not a secret: it names a row of the trail the caller
 * already read.
 */
export interface AuditCursor {
  readonly occurredAt: Date;
  readonly id: string;
}

interface CursorPayload {
  readonly t: string;
  readonly i: string;
}

/** The cursor of the last row of a page, ready to travel in `nextCursor`. */
export function encodeAuditCursor(cursor: AuditCursor): string {
  const payload: CursorPayload = { t: cursor.occurredAt.toISOString(), i: cursor.id };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

/**
 * Reads a cursor the client sent back.
 *
 * @returns the pair, or `undefined` when the value is not a cursor this API
 * produced. The caller answers 400: an unreadable cursor is a bad request, not
 * an empty page, because answering empty would look like the end of the trail.
 */
export function decodeAuditCursor(value: string): AuditCursor | undefined {
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  } catch {
    return undefined;
  }
  if (typeof decoded !== 'object' || decoded === null) {
    return undefined;
  }
  const { t, i } = decoded as Record<string, unknown>;
  if (typeof t !== 'string' || typeof i !== 'string') {
    return undefined;
  }
  const occurredAt = new Date(t);
  if (Number.isNaN(occurredAt.getTime())) {
    return undefined;
  }
  const id = normalizeUuidValue(i);
  if (id === undefined) {
    return undefined;
  }
  return { occurredAt, id };
}
