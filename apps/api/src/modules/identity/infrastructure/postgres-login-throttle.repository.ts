import { and, eq, gte, inArray, or, sql } from 'drizzle-orm';
import type {
  LoginAttemptKey,
  LoginFailureWindow,
  LoginThrottleRepository,
} from '../application/ports/login-throttle.repository';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { loginThrottleLockNames } from '../domain/login-throttle';
import { identityAuditLog as auditTable } from './identity.schema';

/**
 * Drizzle adapter of the login throttle (S3, S7, S24).
 *
 * The count reads the `login_failed` and `password_change_failed` rows of the
 * audit trail, so the throttle and the audit screen can never disagree and no
 * extra state has to be written or pruned. A wrong current password spends the
 * same per-username and per-address budget as a failed login (S22), so both
 * events are counted; `attempt_throttled` is deliberately absent from the list,
 * because a refused attempt must never extend the limit it just reached (S24).
 *
 * Advisory locks are held by the transaction that takes them and released when it
 * commits. Since S23 they are taken only by the short units that decide an
 * attempt (admission and the outcome row), never around argon2: the lock and the
 * count are one atomic step, and the expensive verification happens after it,
 * with no transaction open (reserve, then verify).
 */
export class PostgresLoginThrottleRepository implements LoginThrottleRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async lock(key: LoginAttemptKey): Promise<void> {
    // One lock per key, always in the same order: a pair of attempts that share
    // one key each (same address, different usernames) can block each other but
    // never in a cycle.
    for (const name of loginThrottleLockNames(key)) {
      await this.unitOfWork
        .currentTransaction()
        .execute(sql`select pg_advisory_xact_lock(hashtextextended(${name}, 0))`);
    }
  }

  async countFailures(query: LoginFailureWindow): Promise<number> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select({ total: sql<number>`count(*)::int` })
      .from(auditTable)
      .where(
        and(
          inArray(auditTable.event, ['login_failed', 'password_change_failed']),
          gte(auditTable.occurredAt, query.since),
          or(eq(auditTable.username, query.username), eq(auditTable.address, query.address)),
        ),
      );
    return rows[0]?.total ?? 0;
  }
}
