import { and, desc, eq, gte, inArray, lte, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { AuditEvent } from '../domain/audit';
import { AUDIT_ATTEMPT_EVENTS } from '../domain/audit';
import type {
  AuditListFilter,
  AuditListPage,
  AuditQueryRepository,
} from '../application/ports/audit-query.repository';
import type { AuditLogEntry, AuditUserRef } from '@mipyme-os/contracts';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import {
  branch as branchTable,
  identityAuditLog as auditTable,
  identityUser as userTable,
} from './identity.schema';

/**
 * Drizzle adapter of `AuditQueryRepository` (S40, S9).
 *
 * One statement reads a page: the trail of one business, newest first, with the
 * names the screen shows resolved by left joins to the actor, the target user and
 * the branch. A left join and not an inner one because a failed login of an
 * unknown username has no actor, and a row of a deleted user must still be read
 * (nothing is deleted today, but the trail must not depend on it).
 *
 * The page is a keyset, not an offset: `(occurred_at, id)` is exactly the index
 * `identity_audit_log_business_occurred_idx`, and the rows strictly behind the
 * last one the caller saw are the next page. An offset would read one row further
 * for every page of a trail that grows at the front.
 *
 * `limit + 1` rows are asked for so `nextCursor` is known without a second
 * statement. Nothing here writes: reading the trail is not recorded (S40).
 */
const actor = alias(userTable, 'audit_actor');
const target = alias(userTable, 'audit_target');
const eventBranch = alias(branchTable, 'audit_branch');

const ATTEMPT_EVENTS = new Set<AuditEvent>(AUDIT_ATTEMPT_EVENTS);

interface AuditRow {
  readonly id: string;
  readonly event: AuditEvent;
  readonly occurredAt: Date;
  readonly username: string | null;
  readonly address: string | null;
  readonly oldRole: AuditLogEntry['oldRole'];
  readonly newRole: AuditLogEntry['newRole'];
  readonly actorName: string | null;
  readonly actorUsername: string | null;
  readonly targetName: string | null;
  readonly targetUsername: string | null;
  readonly branchId: string | null;
  readonly branchName: string | null;
}

function userRef(name: string | null, username: string | null): AuditUserRef | null {
  return name === null || username === null ? null : { name, username };
}

function toEntry(row: AuditRow): AuditLogEntry {
  return {
    event: row.event,
    occurredAt: row.occurredAt.toISOString(),
    actor: userRef(row.actorName, row.actorUsername),
    targetUser: userRef(row.targetName, row.targetUsername),
    oldRole: row.oldRole ?? null,
    newRole: row.newRole ?? null,
    branch:
      row.branchId === null || row.branchName === null
        ? null
        : { id: row.branchId, name: row.branchName },
    // Only an attempt names its input; every other event names its users through
    // the refs above and leaves this null (S40).
    attemptedUsername: ATTEMPT_EVENTS.has(row.event) ? row.username : null,
    address: row.address,
  };
}

export class PostgresAuditQueryRepository implements AuditQueryRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async list(filter: AuditListFilter): Promise<AuditListPage> {
    const conditions: SQL[] = [eq(auditTable.businessId, filter.businessId)];
    if (filter.from !== undefined) {
      conditions.push(gte(auditTable.occurredAt, filter.from));
    }
    if (filter.to !== undefined) {
      conditions.push(lte(auditTable.occurredAt, filter.to));
    }
    if (filter.events.length > 0) {
      conditions.push(inArray(auditTable.event, [...filter.events]));
    }
    if (filter.userId !== undefined) {
      const byUser = or(
        eq(auditTable.actorUserId, filter.userId),
        eq(auditTable.targetUserId, filter.userId),
      );
      if (byUser !== undefined) {
        conditions.push(byUser);
      }
    }
    if (filter.cursor !== undefined) {
      conditions.push(
        sql`(${auditTable.occurredAt}, ${auditTable.id}) < (${filter.cursor.occurredAt}, ${filter.cursor.id})`,
      );
    }

    const rows = await this.unitOfWork
      .currentTransaction()
      .select({
        id: auditTable.id,
        event: auditTable.event,
        occurredAt: auditTable.occurredAt,
        username: auditTable.username,
        address: auditTable.address,
        oldRole: auditTable.oldRole,
        newRole: auditTable.newRole,
        actorName: actor.fullName,
        actorUsername: actor.username,
        targetName: target.fullName,
        targetUsername: target.username,
        branchId: eventBranch.id,
        branchName: eventBranch.name,
      })
      .from(auditTable)
      .leftJoin(actor, eq(auditTable.actorUserId, actor.id))
      .leftJoin(target, eq(auditTable.targetUserId, target.id))
      .leftJoin(eventBranch, eq(auditTable.targetBranchId, eventBranch.id))
      .where(and(...conditions))
      .orderBy(desc(auditTable.occurredAt), desc(auditTable.id))
      .limit(filter.limit + 1);

    const page = rows.slice(0, filter.limit);
    const hasMore = rows.length > filter.limit;
    const last = hasMore ? page.at(-1) : undefined;
    return {
      entries: page.map(toEntry),
      nextCursor:
        last === undefined ? null : { occurredAt: last.occurredAt, id: last.id },
    };
  }
}
