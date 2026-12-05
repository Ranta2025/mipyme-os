import { normalizeInventoryUuid } from '../domain/inventory-id';
import { unknownDocument, unknownWarehouse } from './inventory-http-errors';

/**
 * The ids of the inventory paths (S17, S21).
 *
 * Each id is a `uuid` column, so a malformed value is not a row that exists: it answers
 * the same `404` as an id of another business, before any query. Without this, the
 * database would reject the cast with a `500` and the client would see an internal error
 * instead of "el almacén no existe".
 */
export function warehouseIdOf(value: string): string {
  const id = normalizeInventoryUuid(value);
  if (id === undefined) {
    throw unknownWarehouse();
  }
  return id;
}

export function documentIdOf(value: string): string {
  const id = normalizeInventoryUuid(value);
  if (id === undefined) {
    throw unknownDocument();
  }
  return id;
}
