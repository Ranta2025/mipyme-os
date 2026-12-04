/**
 * Normalization of the catalog identifiers (S8-S11).
 *
 * Every id of the catalog is a `uuid` column, so a value that is not one is not a
 * row that exists: the database would reject the cast with a `500` and the client
 * would see an internal error instead of "la categoría no existe". The interface
 * normalizes the value before any query, the same way the identity endpoints do
 * with a user or a branch id.
 *
 * The function lives in the domain because a path id and a body reference are the
 * same rule; it imports nothing.
 */

/** A canonical (lower-case, hyphenated) uuid. */
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/**
 * The id, lower-cased, or `undefined` when the value cannot be one.
 *
 * Callers answer 404 for a path id (the row is not addressable) and 400 for a
 * body reference (the request is malformed); the decision is theirs.
 */
export function normalizeCatalogUuid(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim().toLowerCase();
  return UUID_PATTERN.test(trimmed) ? trimmed : undefined;
}
