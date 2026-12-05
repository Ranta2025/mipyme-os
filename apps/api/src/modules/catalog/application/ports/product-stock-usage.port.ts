/**
 * Driven port: whether a product already holds stock (S23).
 *
 * The catalog declares the question and the **inventory module implements it**, so the
 * catalog never imports inventory: `ProductService.update` asks this port before it
 * changes the base unit of a product or turns `soldByWeight` off, and refuses with the
 * `409` of the contract when the answer is `true`. A quantity of a product is stored in
 * its base unit (S9) and a decimal quantity is only legal while it is sold by weight
 * (S10), so either change would reinterpret stock that already exists.
 *
 * The module that implements it provides the token: the inventory module is global for
 * this one provider (see `apps/api/src/modules/inventory/inventory.module.ts`), so the
 * two verticals stay independent at import level. The catalog imports nothing from
 * inventory, and inventory imports only this module's `index.ts` for the token and the
 * type.
 *
 * The lock order is what makes the answer trustworthy: the catalog takes the actor row and
 * then the **product row `update`** before it asks this port, and a stock movement takes
 * the actor, the warehouse, the **product rows `share` in `id` order** and only then the
 * counter, the balances and the layers. The port itself reads inventory tables without
 * locking them, so neither block waits for the other in a cycle.
 */
export const PRODUCT_STOCK_USAGE = Symbol('ProductStockUsage');

export interface ProductStockUsage {
  /**
   * `true` once the business has any stock balance row or kardex row of the product.
   * The answer is read inside the caller's unit of work, so the caller must hold the
   * product row `update` first: the movement of a first stock takes it `share`, and the
   * two locks are what serialise the question with the movement (S23).
   */
  hasStockActivity(businessId: string, productId: string): Promise<boolean>;
}
