import { describe, expect, it } from 'vitest';
import { decodeProductCursor, encodeProductCursor } from './product-cursor';
import { normalizeCatalogUuid } from './catalog-id';

/**
 * The keyset cursor of the product list (S10) and the id normalization of every
 * catalog path (S8-S11).
 *
 * The cursor is opaque: the panel sends it back unchanged, so the only thing
 * that matters is that a value this API produced comes back exactly and that
 * anything else is refused instead of reaching the query as a `500`.
 */
const PRODUCT_ID = '6f1a1f2e-1c7c-4b7a-9a2e-0b6f0f0f0f0f';

describe('product list cursor (S10)', () => {
  it('round-trips the name and the id of the last row of a page', () => {
    const encoded = encodeProductCursor({ name: 'Café molido', id: PRODUCT_ID });

    expect(encoded).not.toContain('Café');
    expect(decodeProductCursor(encoded)).toEqual({ name: 'Café molido', id: PRODUCT_ID });
  });

  it('refuses anything that is not a cursor this API produced', () => {
    expect(decodeProductCursor('no-es-base64-json')).toBeUndefined();
    expect(decodeProductCursor(Buffer.from('{"n":1}').toString('base64url'))).toBeUndefined();
    // A name without an id, and an id that is not a uuid, are both unreadable.
    expect(
      decodeProductCursor(Buffer.from(JSON.stringify({ n: 'Café' })).toString('base64url')),
    ).toBeUndefined();
    expect(
      decodeProductCursor(Buffer.from(JSON.stringify({ n: 'Café', i: '1' })).toString('base64url')),
    ).toBeUndefined();
    // An empty name cannot be a row of the list: the column is required.
    expect(
      decodeProductCursor(
        Buffer.from(JSON.stringify({ n: '   ', i: PRODUCT_ID })).toString('base64url'),
      ),
    ).toBeUndefined();
  });
});

describe('catalog id normalization (S8-S11)', () => {
  it('accepts a uuid and answers it lower-cased', () => {
    expect(normalizeCatalogUuid(` ${PRODUCT_ID.toUpperCase()} `)).toBe(PRODUCT_ID);
  });

  it('refuses a value the database would reject with a 500', () => {
    expect(normalizeCatalogUuid('')).toBeUndefined();
    expect(normalizeCatalogUuid('no-es-un-uuid')).toBeUndefined();
    expect(normalizeCatalogUuid(undefined)).toBeUndefined();
    expect(normalizeCatalogUuid(42)).toBeUndefined();
  });
});
