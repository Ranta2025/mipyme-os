import type { LoginAttemptKey } from './login-throttle.repository';

/**
 * Driven port: what this process remembers about the attempts of a bucket (S23).
 *
 * S3/S22 keep the limit in the database — the failures are audit rows — but a
 * burst must not reach the database to be refused either: an attempt that needs a
 * connection just to learn that it is over the limit is what turns a burst of
 * logins into a queue on the pool. Two pieces of transient state make the refusal
 * cheap:
 *
 * 1. **Slots.** `reserve` hands out one slot per bucket (username and address)
 *    while paying work is in flight. A burst cannot reach argon2 more times than
 *    the budget the window leaves, and the attempt releases its slot when it
 *    finishes, whatever the outcome.
 * 2. **Exhausted windows.** When an attempt counts the window and finds the limit
 *    reached, `markWindowExhausted` remembers until when. That instant is exact
 *    and not a guess: the failures are audit rows, and while the mark is in force
 *    no attempt is admitted, so no failure can be added and the window clears at
 *    the same moment the mark does — the oldest counted failure plus the window.
 *    The first attempt after it expires counts again, and re-marks if later
 *    failures still hold the limit.
 *
 * Nothing here is state of the business: the failure count is the audit trail, and
 * a restart loses only the marks, which the next unit re-reads from the database.
 */
export const LOGIN_ADMISSION_REPOSITORY = Symbol('LoginAdmissionRepository');

export interface LoginAdmission {
  /** Frees the slot this attempt reserved. Releasing twice does nothing. */
  release(): void;
}

export interface LoginAdmissionRepository {
  /**
   * Attempts of this process that are verifying a password for this username or
   * this address right now (the larger of the two buckets).
   */
  inFlight(key: LoginAttemptKey): number;
  /**
   * Reserves one slot in both buckets when each of them holds fewer than `slots`
   * in flight, where `slots` is the budget the committed failures leave
   * (`maxFailures - failures`). `undefined` means every slot is already taken.
   */
  reserve(key: LoginAttemptKey, slots: number): LoginAdmission | undefined;
  /**
   * Remembers that the window of these buckets is exhausted until `until`, so the
   * attempts that come before that instant are refused without counting or
   * locking (S23).
   */
  markWindowExhausted(key: LoginAttemptKey, until: Date): void;
  /** Whether a window these buckets share is still exhausted at `now`. */
  isWindowExhausted(key: LoginAttemptKey, now: Date): boolean;
}
