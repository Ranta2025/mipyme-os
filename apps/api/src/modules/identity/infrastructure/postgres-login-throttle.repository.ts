import { and, eq, gte, inArray, or, sql } from 'drizzle-orm';
import type {
  LoginAttemptKey,
  LoginFailureWindow,
  LoginFailureWindowState,
  LoginThrottleRepository,
} from '../application/ports/login-throttle.repository';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { loginThrottleLockNames } from '../domain/login-throttle';
import { identityAuditLog as auditTable } from './identity.schema';

/**
 * Drizzle adapter of the login throttle (S3, S7, S23, S24).
 *
 * The count reads the `login_failed` and `password_change_failed` rows of the
 * audit trail, so the throttle and the audit screen can never disagree and no
 * extra state has to be written or pruned. A wrong current password spends the
 * same per-username and per-address budget as a failed login (S22), so both
 * events are counted; `attempt_throttled` is deliberately absent from the list,
 * because a refused attempt must never extend the limit it just reached (S24).
 *
 * Advisory locks are held by the transaction that takes them and released when it
 * commits. Since S23 they are taken **without waiting** — `pg_try_advisory_xact_lock`
 * instead of `pg_advisory_xact_lock` — and only by the short units that decide an
 * attempt (admission and the outcome row), never around argon2. A blocking lock
 * was the reason a burst serialised on the pool: every attempt stood in a queue,
 * with a checked-out connection, while the attempt ahead of it counted.
 *
 * `tryLock` retries a couple of times before giving up, because the critical
 * sections of this process are a few milliseconds long and a wrong password that
 * already spent its argon2 deserves its row (S7). The wait is bounded by
 * construction — a handful of non-blocking calls with a short pause — and never a
 * server-side wait whose length nobody controls.
 */
export class PostgresLoginThrottleRepository implements LoginThrottleRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async tryLock(key: LoginAttemptKey): Promise<boolean> {
    // One lock per key, always in the same order: a pair of attempts that share
    // one key each (same address, different usernames) can block each other but
    // never in a cycle (decision 0007). A key already taken keeps the earlier one
    // until the unit ends, which is harmless: this unit is about to commit.
    for (const name of loginThrottleLockNames(key)) {
      if (!(await this.tryLockName(name))) {
        return false;
      }
    }
    return true;
  }

  async countFailures(query: LoginFailureWindow): Promise<LoginFailureWindowState> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select({
        total: sql<number>`(count(*))::int`,
        // Seconds as a float, so the driver cannot hand back a timestamp string
        // whose parsing would depend on its format (S23).
        oldest: sql<number | null>`(extract(epoch from min(${auditTable.occurredAt})))::float8`,
        // The same count and the same oldest instant, per bucket: the union can
        // reach the limit with neither bucket at it (S3, S23).
        usernameTotal: sql<number>`(count(*) filter (where ${auditTable.username} = ${query.username}))::int`,
        oldestUsername: sql<
          number | null
        >`(extract(epoch from (min(${auditTable.occurredAt}) filter (where ${auditTable.username} = ${query.username}))))::float8`,
        addressTotal: sql<number>`(count(*) filter (where ${auditTable.address} = ${query.address}))::int`,
        oldestAddress: sql<
          number | null
        >`(extract(epoch from (min(${auditTable.occurredAt}) filter (where ${auditTable.address} = ${query.address}))))::float8`,
      })
      .from(auditTable)
      .where(
        and(
          inArray(auditTable.event, ['login_failed', 'password_change_failed']),
          gte(auditTable.occurredAt, query.since),
          or(eq(auditTable.username, query.username), eq(auditTable.address, query.address)),
        ),
      );
    const row = rows[0];
    return {
      failures: row?.total ?? 0,
      oldestFailureAt: instantOf(row?.oldest),
      usernameFailures: row?.usernameTotal ?? 0,
      oldestUsernameFailureAt: instantOf(row?.oldestUsername),
      addressFailures: row?.addressTotal ?? 0,
      oldestAddressFailureAt: instantOf(row?.oldestAddress),
    };
  }

  /**
   * Takes the throttle of this username and this address and keeps it until the
   * unit ends; it waits when another unit holds it.
   *
   * Only the outcome row of an attempt that already verified a password is written
   * under this wait. Its queue is bounded by the admission slots — at most the
   * budget of the window — so it can never become the queue of a burst, and it is
   * what keeps the count and the failure row atomic: a reservation can never miss
   * a failure, so the limit stays exact (S3, S23).
   */
  async lock(key: LoginAttemptKey): Promise<void> {
    for (const name of loginThrottleLockNames(key)) {
      await this.unitOfWork
        .currentTransaction()
        .execute(sql`select pg_advisory_xact_lock(hashtextextended(${name}, 0))`);
    }
  }

  /** One non-blocking claim of a single lock name, with a bounded retry (S23). */
  private async tryLockName(name: string): Promise<boolean> {
    for (let attempt = 0; attempt < LOCK_CLAIM_ATTEMPTS; attempt += 1) {
      const result = await this.unitOfWork
        .currentTransaction()
        .execute(sql`select pg_try_advisory_xact_lock(hashtextextended(${name}, 0)) as locked`);
      const row = result.rows[0] as { locked?: boolean } | undefined;
      if (row?.locked === true) {
        return true;
      }
      if (attempt < LOCK_CLAIM_ATTEMPTS - 1) {
        await sleep(LOCK_CLAIM_PAUSE_MS);
      }
    }
    return false;
  }
}

/** Non-blocking claims of one lock name before the attempt is refused (S23). */
const LOCK_CLAIM_ATTEMPTS = 3;
/** Pause between two claims: the critical sections of a unit are that short. */
const LOCK_CLAIM_PAUSE_MS = 2;

/** The instant of a count read as epoch seconds, or `null` when it is empty. */
function instantOf(epochSeconds: number | null | undefined): Date | null {
  if (epochSeconds === null || epochSeconds === undefined || !Number.isFinite(epochSeconds)) {
    return null;
  }
  return new Date(Math.round(epochSeconds * 1000));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
