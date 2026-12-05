/**
 * The fixed lock order of the stock keys (S20).
 *
 * Every movement locks the cached balance rows it touches with `SELECT … FOR UPDATE`
 * **in one order**: warehouse id, product id and variant id, all ascending, with a
 * missing variant first. Without that order two requests that need the same rows in
 * opposite directions could each hold what the other waits for, and PostgreSQL would
 * resolve it by killing one with a deadlock (`40P01`). With it, the second request
 * waits, and its wait ends when the first commits.
 *
 * The key is the unique index of `inventory_stock_balance`:
 * `(business_id, warehouse_id, product_id, coalesce(variant_id, zero uuid))`. The
 * business is not part of the comparison because one request belongs to one business
 * (S6), and a missing variant sorts first so it has one place in the order.
 */
export interface StockLockKey {
  readonly warehouseId: string;
  readonly productId: string;
  /** `null` is the product-level key of a product without variants (S18). */
  readonly variantId: string | null;
}

/** Compares two ids the way the database orders text: byte order, ascending. */
function compareIds(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

/**
 * The order of S20: warehouse, then product, then variant, all ascending, with a
 * missing variant before every variant of the same product.
 */
export function compareStockKeys(left: StockLockKey, right: StockLockKey): number {
  const warehouse = compareIds(left.warehouseId, right.warehouseId);
  if (warehouse !== 0) {
    return warehouse;
  }
  const product = compareIds(left.productId, right.productId);
  if (product !== 0) {
    return product;
  }
  if (left.variantId === right.variantId) {
    return 0;
  }
  if (left.variantId === null) {
    return -1;
  }
  if (right.variantId === null) {
    return 1;
  }
  return compareIds(left.variantId, right.variantId);
}

/**
 * Sorts the keys of one transaction and drops the repeats, so every balance row is
 * locked exactly once and always in the same direction (S20). The list it receives is
 * left untouched.
 */
export function stockLockOrder<Key extends StockLockKey>(keys: readonly Key[]): readonly Key[] {
  const ordered = [...keys].sort(compareStockKeys);
  const unique: Key[] = [];

  for (const key of ordered) {
    const previous = unique.at(-1);
    if (
      previous !== undefined &&
      previous.warehouseId === key.warehouseId &&
      previous.productId === key.productId &&
      previous.variantId === key.variantId
    ) {
      continue;
    }
    unique.push(key);
  }

  return unique;
}
