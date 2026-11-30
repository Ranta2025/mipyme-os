/**
 * Driven port: the login throttle of S3, counted on the audit trail.
 *
 * Two operations that belong together: `tryLock` claims the throttle of a
 * username and an address across every connection of the install, and
 * `countFailures` reads the window the audit trail already holds. Doing both
 * inside the unit of work of one login makes the check and the row that records
 * the failure a single atomic step — reserve, then verify — so a parallel burst
 * cannot get more passwords verified than the limit allows.
 *
 * The claim is **non-blocking** on purpose (S23): an attempt that finds the
 * throttle taken answers 429 at once instead of standing in a queue. A blocking
 * lock is what made a burst of 3000 logins serialise behind the ten connections
 * of the pool: every attempt waited, holding its connection, for the attempt
 * ahead of it.
 *
 * The count reads the audit rows on purpose (decision 0006): a separate table of
 * attempts would duplicate state, need pruning and could disagree with the trail.
 */
export const LOGIN_THROTTLE_REPOSITORY = Symbol('LoginThrottleRepository');

/** What the throttle counts an attempt by: the normalized username and the address. */
export interface LoginAttemptKey {
  readonly username: string;
  readonly address: string;
}

export interface LoginFailureWindow extends LoginAttemptKey {
  /** Failures at or after this instant are counted. */
  readonly since: Date;
}

/** The counted window: how many failures, and when the oldest one happened. */
export interface LoginFailureWindowState {
  /** Failures of this username or this address inside the window. */
  readonly failures: number;
  /**
   * Moment of the oldest counted failure, `null` when the window is empty. It is
   * what tells the process when the window clears: an attempt that finds the
   * limit reached can then refuse on its own until that instant, without asking
   * the database again (S23).
   */
  readonly oldestFailureAt: Date | null;
}

export interface LoginThrottleRepository {
  /**
   * Claims the throttle of this username and this address for the current unit of
   * work **without waiting**, and keeps it until the unit ends. `false` means
   * another unit is inside its critical section: the attempt is refused instead
   * of queued (S23), so no attempt waits while holding a connection.
   *
   * Both keys are always taken in the same order, so two attempts that share only
   * one of them can never close a cycle (decision 0007).
   */
  tryLock(key: LoginAttemptKey): Promise<boolean>;
  /**
   * Takes the throttle of this username and this address and keeps it until the
   * unit ends, waiting for it when another unit holds it.
   *
   * Only the unit that writes the **outcome** of an attempt that already verified
   * a password uses it. That wait cannot become the queue of a burst: it is
   * bounded by the admission slots — at most the budget of the window — and a unit
   * holds the locks for a count and one insert. It is what keeps the count and the
   * row atomic, so no failure can be missed by a reservation and the limit stays
   * exact (S3, S23).
   */
  lock(key: LoginAttemptKey): Promise<void>;
  /**
   * Failures recorded for this username **or** from this address since `since`,
   * and the moment of the oldest one. Counts the failed logins and the failed
   * own-password changes: both spend the same per-username and per-address budget
   * (S22).
   */
  countFailures(query: LoginFailureWindow): Promise<LoginFailureWindowState>;
}
