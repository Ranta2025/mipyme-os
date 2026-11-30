import type { LoginThrottleBucket } from '../../domain/login-throttle';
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
 *    no attempt of the marked window is admitted, so no failure can be added and
 *    the window clears at the same moment the mark does — the oldest counted
 *    failure of that window plus the window. The first attempt after it expires
 *    counts again, and re-marks if later failures still hold the limit.
 *
 *    The mark never covers more than the database would refuse: the count is the
 *    union of a username and an address, so reaching it does not say which bucket
 *    filled it, and a mark of both would lock out a username whose only failure
 *    came from an already exhausted address (S3). Only a bucket that reached the
 *    limit on its own is marked; otherwise the mark is the exact pair of the
 *    attempt, which closes that username from that address and nothing else.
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
   * Remembers that one window is exhausted until `until`, so the attempts it
   * closes are refused without counting or locking (S23). Only a bucket the
   * database count itself would refuse may be marked: a bucket that reached the
   * limit on its own, or the exact pair of the attempt when only the union did.
   */
  markWindowExhausted(bucket: LoginThrottleBucket, until: Date): void;
  /** Whether a window this attempt belongs to is still exhausted at `now`. */
  isWindowExhausted(key: LoginAttemptKey, now: Date): boolean;
}
