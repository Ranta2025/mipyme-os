import { and, eq } from 'drizzle-orm';
import type { BranchReference, BranchRepository } from '../application/ports/branch.repository';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { branchView } from './inventory-identity.tables';

/**
 * Drizzle adapter of `BranchRepository` (S17): the identity `branch` row, read through
 * the read-only projection of `inventory-identity.tables.ts`.
 *
 * It is one statement and it takes no lock: the composite foreign key of the warehouse
 * (`(business_id, branch_id) → branch(business_id, id)`) is what keeps a warehouse in a
 * branch of its own business, and this read only chooses between the `404` of the
 * contract and a `23503` that would reach the client as a `500`. A branch is never
 * deleted, so a row read here cannot disappear under the insert.
 */
const columns = {
  id: branchView.id,
  businessId: branchView.businessId,
  isActive: branchView.isActive,
};

export class PostgresBranchRepository implements BranchRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async findInBusiness(branchId: string, businessId: string): Promise<BranchReference | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(branchView)
      .where(and(eq(branchView.id, branchId), eq(branchView.businessId, businessId)))
      .limit(1);
    return rows[0];
  }
}
