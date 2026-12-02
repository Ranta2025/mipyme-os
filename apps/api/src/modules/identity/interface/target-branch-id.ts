import { normalizeUuidValue } from '../domain/uuid';
import { branchNotFound } from './identity-http-errors';

/**
 * The target branch id of a branch path (S37).
 *
 * It is normalized like a user id (S29): the id is a `uuid` column, so a
 * malformed one is not a branch that exists and answers the same `404` as one of
 * another business, before any query. The database would reject the cast with a
 * `500`, and the client would see an internal error instead of "la sucursal no
 * existe".
 */
export function uuidBranchId(value: string): string {
  const id = normalizeUuidValue(value);
  if (id === undefined) {
    throw branchNotFound();
  }
  return id;
}
