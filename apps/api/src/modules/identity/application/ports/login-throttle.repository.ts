/**
 * Driven port: the login throttle of S3, counted on the audit trail.
 *
 * Two operations that belong together: `lock` serialises every attempt that
 * shares a username or an address across every connection of the install, and
 * `countFailures` reads the rows the audit trail already holds. Doing both
 * inside the unit of work of one login makes the check and the row that records
 * the failure a single atomic step — reserve, then verify — so a parallel burst
 * cannot get more passwords verified than the limit allows.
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

export interface LoginThrottleRepository {
  /**
   * Waits until no other unit of work is inside the window of this username or
   * this address, and keeps both locks until the unit ends. Serialisation is what
   * makes a check-then-act on the failure count safe.
   */
  lock(key: LoginAttemptKey): Promise<void>;
  /**
   * Failures recorded for this username **or** from this address since `since`.
   * Counts the failed logins and the failed own-password changes: both spend the
   * same per-username and per-address budget (S22).
   */
  countFailures(query: LoginFailureWindow): Promise<number>;
}
