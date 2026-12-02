import { normalizeUuidValue } from '../domain/uuid';
import { userNotFound } from './identity-http-errors';

/**
 * The target user id of a management path (S12, S29).
 *
 * A user id is a `uuid` column, so a malformed one is not a user that exists: it
 * answers the same `404` as an id of another business, and it answers before any
 * query — the database would reject the cast with a `500`, and the client would
 * see an internal error instead of "no such user" (S12).
 *
 * The value is normalized to lower case here, at the single boundary every user
 * route goes through, so the id the panel sends in another case is the same user
 * for the lookup and for the comparisons the service makes against the session:
 * the owner protection and the self-management refusal see the same row for
 * every spelling (S11, S29).
 */
/** @throws the 404 of `userNotFound` when the value cannot name a user. */
export function uuidTargetId(value: string): string {
  const id = normalizeUuidValue(value);
  if (id === undefined) {
    throw userNotFound();
  }
  return id;
}
