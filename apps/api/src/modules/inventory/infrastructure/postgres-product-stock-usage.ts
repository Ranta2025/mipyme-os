import { sql } from 'drizzle-orm';
import type { ProductStockUsage } from '../../catalog';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';

/**
 * The catalog guard the inventory module answers (S23).
 *
 * The catalog declares the port in its own application layer and never imports the
 * inventory module; the inventory module implements it and provides it globally, so
 * `ProductService.update` can ask "does this product already hold stock?" without the
 * two verticals depending on each other (`.dependency-cruiser.cjs`,
 * `api-module-internals-are-private`).
 *
 * The answer is `true` once the business has **any** balance row or kardex row of the
 * product: a balance row appears with the first movement of any key of the product and
 * stays afterwards (nothing is deleted), and the kardex is the movement history. A
 * product that only ever received stock and lost it all still has both, which is
 * exactly what S23 freezes — its base unit and its weight rule.
 *
 * The read happens inside the caller's transaction, so the product edit and the answer
 * are decided on the same state of the inventory. It takes **no lock of the inventory
 * tables** on purpose: what serialises the answer with a movement is the product row, held
 * `update` by the edit and `share` by the posting (S23), and a lock here would be a cycle
 * between the two blocks instead.
 */
export class PostgresProductStockUsage implements ProductStockUsage {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async hasStockActivity(businessId: string, productId: string): Promise<boolean> {
    const result = await this.unitOfWork.currentTransaction().execute<{ has_activity: boolean }>(
      sql`select (
            exists (
              select 1 from inventory_stock_balance
              where business_id = ${businessId} and product_id = ${productId}
            )
            or exists (
              select 1 from inventory_kardex
              where business_id = ${businessId} and product_id = ${productId}
            )
          ) as has_activity`,
    );
    return result.rows[0]?.has_activity === true;
  }
}
