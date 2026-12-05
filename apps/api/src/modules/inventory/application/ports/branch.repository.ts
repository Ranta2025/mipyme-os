/**
 * Driven port: the branch a warehouse belongs to (S17).
 *
 * The `branch` table belongs to the identity module, and a module is reachable only
 * through its `index.ts` (`.dependency-cruiser.cjs`, `api-module-internals-are-private`).
 * The catalog solved the same problem for `identity_user` with a **read-only
 * projection** of the columns it needs (`catalog-actor.table.ts`), and this port
 * follows that precedent: the adapter declares the two columns below and never
 * writes here, while migration 0009 owns the real table and its composite key.
 *
 * The check exists for the `404` of the contract: the composite foreign key
 * `(business_id, branch_id) → branch(business_id, id)` would answer a `23503`, which
 * reaches the client as a `500` instead of "la sucursal no existe".
 */
export const BRANCH_REPOSITORY = Symbol('BranchRepository');

export interface BranchReference {
  readonly id: string;
  readonly businessId: string;
  readonly isActive: boolean;
}

export interface BranchRepository {
  /** The branch of the session's business, or `undefined` when there is none. */
  findInBusiness(branchId: string, businessId: string): Promise<BranchReference | undefined>;
}
