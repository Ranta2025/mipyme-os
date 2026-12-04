import { normalizeCatalogUuid } from './catalog-id';

/**
 * The opaque cursor of the product page (S10).
 *
 * The list is read with a keyset over `(lower(name), id)`, so the cursor carries
 * exactly that pair: the last row the caller received. The screen sends it back
 * unchanged and never builds or reads one, so its shape is not part of the
 * contract.
 *
 * It travels as base64url JSON instead of a visible pair for two reasons: the
 * screen cannot reorder it by accident, and a malformed value is refused here
 * (the endpoint answers 400) instead of reaching the query as a `500`. The pair is
 * not a secret: it names a row the caller already read.
 */
export interface ProductCursor {
  /** Name of the last row of the page; the repository compares its lower case. */
  readonly name: string;
  readonly id: string;
}

interface CursorPayload {
  readonly n: string;
  readonly i: string;
}

/** The cursor of the last row of a page, ready to travel in `nextCursor`. */
export function encodeProductCursor(cursor: ProductCursor): string {
  const payload: CursorPayload = { n: cursor.name, i: cursor.id };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

/**
 * Reads a cursor the client sent back.
 *
 * @returns the pair, or `undefined` when the value is not a cursor this API
 * produced. The caller answers 400: an unreadable cursor is a bad request, not an
 * empty page, because an empty page would look like the end of the list.
 */
export function decodeProductCursor(value: string): ProductCursor | undefined {
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  } catch {
    return undefined;
  }
  if (typeof decoded !== 'object' || decoded === null) {
    return undefined;
  }
  const { n, i } = decoded as Record<string, unknown>;
  if (typeof n !== 'string' || typeof i !== 'string') {
    return undefined;
  }
  const name = n.trim();
  if (name === '') {
    return undefined;
  }
  const id = normalizeCatalogUuid(i);
  if (id === undefined) {
    return undefined;
  }
  return { name, id };
}
