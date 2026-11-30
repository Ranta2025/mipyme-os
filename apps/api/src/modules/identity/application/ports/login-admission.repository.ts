import type { LoginAttemptKey } from './login-throttle.repository';

/**
 * Driven port: the admission slots of an attempt (S23).
 *
 * S3/S22 keep the limit in the database — the failures are audit rows — but a
 * burst must not reach argon2 before the limit is committed: an attempt verifies
 * its password *outside* any transaction, so the only way to keep the limit the
 * source of truth without holding a connection is to reserve the budget before
 * verifying.
 *
 * `reserve` is the reservation: it hands out one slot per bucket (username and
 * address) while paying work is in flight, and the attempt releases it when it
 * finishes, whatever the outcome. The count of committed failures is still what
 * decides; the slots only keep a parallel burst from spending `argon2` on
 * attempts the limit is about to refuse.
 *
 * The slots are per process on purpose: they are transient state, not state of
 * the business. The limit itself never lives here — a restart loses nothing but
 * the queue of attempts that were already in flight.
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
}
