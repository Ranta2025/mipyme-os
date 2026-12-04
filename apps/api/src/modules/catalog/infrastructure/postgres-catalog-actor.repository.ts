import { and, eq } from 'drizzle-orm';
import type { CatalogActor, CatalogActorRepository } from '../application/ports/catalog-actor.repository';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { identityUserView } from './catalog-actor.table';

/**
 * Drizzle adapter of `CatalogActorRepository` (S12).
 *
 * Two statements, both through `currentTransaction()`: the role the change is
 * authorised with is the one this transaction sees, and on a write path the row
 * stays locked until the unit commits, so a concurrent demotion waits instead of
 * slipping between the check and the change (decision 0007).
 *
 * Only `SELECT` here: the identity module owns the row, and the application role
 * grants the catalog nothing new.
 */
const columns = {
  id: identityUserView.id,
  businessId: identityUserView.businessId,
  role: identityUserView.role,
  isActive: identityUserView.isActive,
};

export class PostgresCatalogActorRepository implements CatalogActorRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async findInBusiness(userId: string, businessId: string): Promise<CatalogActor | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(identityUserView)
      .where(
        and(eq(identityUserView.id, userId), eq(identityUserView.businessId, businessId)),
      )
      .limit(1);
    return rows[0];
  }

  async lockInBusiness(userId: string, businessId: string): Promise<CatalogActor | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(identityUserView)
      .where(
        and(eq(identityUserView.id, userId), eq(identityUserView.businessId, businessId)),
      )
      // The lock that keeps the permission check and its change one step (S12).
      .for('update');
    return rows[0];
  }
}
