import type {
  CatalogAuditRepository,
  NewCatalogAuditEntry,
} from '../application/ports/catalog-audit.repository';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { catalogAuditLog } from './catalog.schema';

/**
 * Drizzle adapter of `CatalogAuditRepository` (S12).
 *
 * Only `insert` exists here, and the table refuses `UPDATE`, `DELETE` and
 * `TRUNCATE` with a trigger each: the append-only rule is enforced by the
 * database, not by the absence of a method, and the application role holds only
 * `SELECT` and `INSERT` on it (decision 0008).
 *
 * The caller passes the instant of the change, so the row and the change it
 * describes are written in one unit of work and a rollback takes the record with
 * it.
 */
export class PostgresCatalogAuditRepository implements CatalogAuditRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async append(entry: NewCatalogAuditEntry): Promise<void> {
    await this.unitOfWork.currentTransaction().insert(catalogAuditLog).values({
      businessId: entry.businessId,
      event: entry.event,
      actorUserId: entry.actorUserId,
      targetKind: entry.targetKind,
      targetId: entry.targetId,
      oldValues: entry.oldValues === null ? null : { ...entry.oldValues },
      newValues: entry.newValues === null ? null : { ...entry.newValues },
      occurredAt: entry.occurredAt,
    });
  }
}
