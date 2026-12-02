/**
 * The canonical form of a `uuid` identifier (S12, S29).
 *
 * User and branch ids are `uuid` columns, so a value that is not one is not a
 * row that exists. The interface refuses it before any query — PostgreSQL would
 * reject the cast with a `500` — and every route normalizes the letter case, so
 * the id the panel sends in another case names the same row.
 *
 * A single pattern serves the user routes, the branch routes and the opaque
 * cursor of the audit page, so a new identifier path cannot accept a shape the
 * others refuse.
 */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Whether the value is a `uuid` in any letter case. */
export function isUuidValue(value: string): boolean {
  return UUID_PATTERN.test(value);
}

/** The canonical lower-case spelling of a `uuid`, or `undefined` when it is not one. */
export function normalizeUuidValue(value: string): string | undefined {
  return isUuidValue(value) ? value.toLowerCase() : undefined;
}
