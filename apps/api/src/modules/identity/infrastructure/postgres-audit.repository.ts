import { and, eq, gte, or, sql } from 'drizzle-orm';
import type { AuditEntry } from '../domain/audit';
import type { AuditRepository, LoginFailureQuery } from '../application/ports/audit.repository';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { identityAuditLog as auditTable } from './identity.schema';

/**
 * Drizzle adapter of `AuditRepository` (S3, S7, S9).
 *
 * Only `insert` and `select` exist here, and the table refuses UPDATE and DELETE
 * with a trigger: the append-only rule is enforced by the database, not by the
 * absence of a method.
 *
 * The failure count of the throttle reads the same rows the audit screen will
 * show, so the throttle cannot disagree with the trail and no extra state is
 * written per attempt.
 */
export class PostgresAuditRepository implements AuditRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async append(entry: AuditEntry): Promise<void> {
    await this.unitOfWork.currentTransaction().insert(auditTable).values({
      businessId: entry.businessId,
      event: entry.event,
      actorUserId: entry.actorUserId,
      username: entry.username,
      address: entry.address,
      occurredAt: entry.occurredAt,
    });
  }

  async countRecentFailedLogins(query: LoginFailureQuery): Promise<number> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select({ total: sql<number>`count(*)::int` })
      .from(auditTable)
      .where(
        and(
          eq(auditTable.event, 'login_failed'),
          gte(auditTable.occurredAt, query.since),
          or(eq(auditTable.username, query.username), eq(auditTable.address, query.address)),
        ),
      );
    return rows[0]?.total ?? 0;
  }
}
