import type { AuditEntry } from '../domain/audit';
import type { AuditRepository } from '../application/ports/audit.repository';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { identityAuditLog as auditTable } from './identity.schema';

/**
 * Drizzle adapter of `AuditRepository` (S7, S9).
 *
 * Only `insert` exists here, and the table refuses UPDATE, DELETE and TRUNCATE
 * with a trigger each: the append-only rule is enforced by the database, not by
 * the absence of a method. The failure count the login throttle reads lives in
 * `postgres-login-throttle.repository.ts`, next to the locks that make it
 * atomic; it reads these same rows.
 */
export class PostgresAuditRepository implements AuditRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async append(entry: AuditEntry): Promise<void> {
    await this.unitOfWork.currentTransaction().insert(auditTable).values({
      businessId: entry.businessId,
      event: entry.event,
      actorUserId: entry.actorUserId,
      targetUserId: entry.targetUserId ?? null,
      targetBranchId: entry.targetBranchId ?? null,
      oldRole: entry.oldRole ?? null,
      newRole: entry.newRole ?? null,
      username: entry.username,
      address: entry.address,
      occurredAt: entry.occurredAt,
    });
  }
}
