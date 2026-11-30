import type { LoginRequest, SessionResponse } from '@mipyme-os/contracts';
import { isDatabaseContention } from '../../../kernel/database-contention';
import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { AuditRepository } from './ports/audit.repository';
import type { BusinessRepository } from './ports/business.repository';
import type { LoginAdmission, LoginAdmissionRepository } from './ports/login-admission.repository';
import type { LoginAttemptKey, LoginThrottleRepository } from './ports/login-throttle.repository';
import type { SessionRepository } from './ports/session.repository';
import type { UserRepository } from './ports/user.repository';
import type { Business } from '../domain/business';
import type { Clock } from '../domain/ports/clock.port';
import type { PasswordHasher } from '../domain/ports/password-hasher.port';
import type { SessionTokenProvider } from '../domain/ports/session-token.port';
import type { SessionExpiryPolicy } from '../domain/session';
import {
  exhaustedWindowMarks,
  isThrottled,
  throttleWindowStart,
  windowAfterFailure,
  type LoginFailureCounts,
  type LoginThrottlePolicy,
} from '../domain/login-throttle';
import { DUMMY_PASSWORD_HASH } from '../domain/password';
import { normalizeUsername } from '../domain/username';
import { toSessionUser, type User } from '../domain/user';

/**
 * Outcome of a login attempt (S3).
 *
 * It is a result instead of a thrown error because the failure has to be
 * committed: the audit row of a failed login is written in the same unit as the
 * decision it describes (S7), and throwing inside `unitOfWork.run()` would roll
 * that row back. The interface layer turns each kind into its HTTP answer.
 */
export type LoginResult =
  | { readonly kind: 'ok'; readonly session: SessionResponse; readonly token: string }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'throttled' };

export interface LoginServiceDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly businesses: BusinessRepository;
  readonly users: UserRepository;
  readonly sessions: SessionRepository;
  readonly audit: AuditRepository;
  readonly throttleAttempts: LoginThrottleRepository;
  readonly admissions: LoginAdmissionRepository;
  readonly passwordHasher: PasswordHasher;
  readonly tokens: SessionTokenProvider;
  readonly clock: Clock;
  readonly sessionPolicy: SessionExpiryPolicy;
  readonly throttle: LoginThrottlePolicy;
}

export interface LoginInput extends LoginRequest {
  /** Address the request came from, for the per-address throttle. */
  readonly address: string;
}

/**
 * Login (S3, S23).
 *
 * A wrong user, a wrong password and an inactive user take different paths but
 * answer the same `invalid` result, and every one of them spends exactly one
 * password verification — an unknown username verifies the fixed dummy hash — so
 * neither the body, the status nor the response time says which case it was (S3).
 *
 * The attempt runs in short units of work and the expensive part between them:
 *
 * 1. **Refuse.** An attempt whose username or address is already over the limit
 *    (`admissions.isWindowExhausted`) or whose budget is fully taken
 *    (`admissions.inFlight`) is answered 429 with one `attempt_throttled` row and
 *    nothing else: no lock, no count, no argon2 (S23, S24).
 * 2. **Reserve.** One unit *tries* the throttle locks of the username and the
 *    address without waiting, counts the failures of the window and reserves an
 *    admission slot (S23). A lock held by another attempt is a refusal too: the
 *    answer is 429 instead of a queue, so no attempt waits while holding a
 *    connection. When the count reaches the limit the unit marks the window
 *    exhausted until it clears, which is what keeps the rest of a burst from
 *    asking the database again.
 * 3. **Verify.** argon2 runs with no transaction open and no row locked, so a
 *    burst never holds a pooled connection while it hashes.
 * 4. **Decide.** A failure re-counts under the throttle locks and records
 *    `login_failed`, or `attempt_throttled` if another attempt of the window used
 *    the last slot meanwhile (so the limit is never exceeded). A success locks
 *    its own row and compares what it verified with the row, so a revoking action
 *    (reset, deactivation, role change) either commits before that lock and turns
 *    the answer into `invalid`, or waits for it and revokes the new session in its
 *    own unit: no session of older state survives it (S13).
 *
 * A database that is merely busy — the pool cannot lend a connection during the
 * burst, or the server cancelled a lock wait — is a refusal as well (S23); a
 * database that is down keeps its error path and the envelope of S34, because the
 * classification never covers a refused connection or a missing relation.
 *
 * The lock order is the one of decision 0007 — the throttle locks of the username
 * and the address first, the user row afterwards — and no unit ever holds a row
 * while waiting for a throttle lock.
 */
export const LOGIN_SERVICE = Symbol('LoginService');

/** What the reservation phase learned, for the two phases that follow it. */
type Admission =
  | { readonly kind: 'throttled' }
  | {
      readonly kind: 'admitted';
      readonly slot: LoginAdmission;
      readonly user: User | undefined;
      readonly business: Business | undefined;
    };

export class LoginService {
  constructor(private readonly deps: LoginServiceDependencies) {}

  async login(input: LoginInput): Promise<LoginResult> {
    const key: LoginAttemptKey = {
      username: normalizeUsername(input.username),
      address: input.address,
    };

    try {
      const admission = await this.admit(key);
      if (admission.kind === 'throttled') {
        return { kind: 'throttled' };
      }

      try {
        const user = admission.user;
        // Verified before `isActive` is read, and regardless of it: an inactive user
        // costs the same verification and answers the same 401 (S3). An unknown
        // username verifies the dummy hash for the same reason.
        const matches = await this.deps.passwordHasher.verify(
          user?.passwordHash ?? DUMMY_PASSWORD_HASH,
          input.password,
        );

        const business = admission.business;
        if (user === undefined || !matches || !user.isActive || business === undefined) {
          return await this.recordFailure(key, user?.businessId ?? null);
        }
        return await this.openSession(key, user, business);
      } finally {
        admission.slot.release();
      }
    } catch (error) {
      // A burst that keeps the pool busy is the throttle doing its job, not a
      // defect of the install (S23); a database that is down keeps its 500 and the
      // envelope without driver text (S34).
      if (isDatabaseContention(error)) {
        return { kind: 'throttled' };
      }
      throw error;
    }
  }

  /**
   * The reservation: the refusal of an exhausted or saturated bucket, the
   * non-blocking throttle locks, the failure count and the admission slot. The
   * user and its business are read in this same unit with two indexed reads and no
   * lock on either. No argon2 runs here (S23).
   */
  private async admit(key: LoginAttemptKey): Promise<Admission> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();

      // A bucket that already occupies the whole budget, or whose window this
      // process already saw exhausted, is refused without touching a lock, without
      // counting and without reading the business it is not going to use: the
      // answer is quick and the pool stays free for the requests that are not part
      // of the burst (S23). The user is still read, because the refusal belongs to
      // its business in the audit trail (S7, S24).
      if (this.mustRefuseFast(key, now)) {
        const knownUser = await this.deps.users.findByUsername(key.username);
        await this.recordThrottled(key, knownUser?.businessId ?? null, now);
        return { kind: 'throttled' } as const;
      }

      const user = await this.deps.users.findByUsername(key.username);
      const business =
        user === undefined ? undefined : await this.deps.businesses.findById(user.businessId);
      const businessId = user?.businessId ?? null;

      // Non-blocking on purpose (S23): an attempt that finds the throttle taken
      // joins the burst's refusal instead of queueing behind it, so nothing waits
      // while holding a connection.
      if (!(await this.deps.throttleAttempts.tryLock(key))) {
        await this.recordThrottled(key, businessId, now);
        return { kind: 'throttled' } as const;
      }

      const window = await this.deps.throttleAttempts.countFailures({
        ...key,
        since: throttleWindowStart(this.deps.throttle, now),
      });
      const slot = isThrottled(this.deps.throttle, window.failures)
        ? undefined
        : this.deps.admissions.reserve(key, this.deps.throttle.maxFailures - window.failures);
      if (slot === undefined) {
        if (isThrottled(this.deps.throttle, window.failures)) {
          this.rememberExhaustedWindow(key, window, now);
        }
        await this.recordThrottled(key, businessId, now);
        return { kind: 'throttled' } as const;
      }

      return { kind: 'admitted', slot, user, business } as const;
    });
  }

  /** Whether this attempt can be refused without asking the database (S23). */
  private mustRefuseFast(key: LoginAttemptKey, now: Date): boolean {
    return (
      this.deps.admissions.inFlight(key) >= this.deps.throttle.maxFailures ||
      this.deps.admissions.isWindowExhausted(key, now)
    );
  }

  /**
   * Remembers until when the window is exhausted, so the rest of the burst is
   * refused without counting (S23).
   *
   * The rule of which window is remembered lives in `exhaustedWindowMarks`: the
   * count of the database is the union of both buckets, so only a bucket that
   * reached the limit on its own is marked, and the exact pair of the attempt when
   * the limit came from the sum of two buckets below it (S3).
   */
  private rememberExhaustedWindow(
    key: LoginAttemptKey,
    window: LoginFailureCounts,
    now: Date,
  ): void {
    for (const mark of exhaustedWindowMarks(this.deps.throttle, key, window, now)) {
      this.deps.admissions.markWindowExhausted(mark.bucket, mark.until);
    }
  }

  /** Remembers the window this attempt's own failure just closed (S23). */
  private rememberExhaustedAfterFailure(
    key: LoginAttemptKey,
    window: LoginFailureCounts,
    now: Date,
  ): void {
    this.rememberExhaustedWindow(key, windowAfterFailure(window, now), now);
  }

  /**
   * Records a failed attempt in its own short unit, under the throttle locks: if
   * another attempt of the window spent the last slot while this one verified,
   * the row is `attempt_throttled` and the answer 429 (S3, S24).
   */
  private async recordFailure(
    key: LoginAttemptKey,
    businessId: string | null,
  ): Promise<LoginResult> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();

      // This is an outcome row, not a reservation: the count and the row are taken
      // under the blocking lock so that no reservation can miss a failure and let
      // the window verify one password more than the limit (S3, S23). The wait is
      // bounded by the admission slots, never by the size of the burst.
      await this.deps.throttleAttempts.lock(key);
      const window = await this.deps.throttleAttempts.countFailures({
        ...key,
        since: throttleWindowStart(this.deps.throttle, now),
      });
      if (isThrottled(this.deps.throttle, window.failures)) {
        this.rememberExhaustedWindow(key, window, now);
        await this.recordThrottled(key, businessId, now);
        return { kind: 'throttled' } as const;
      }

      await this.appendFailure(key, businessId, now);
      if (window.failures + 1 >= this.deps.throttle.maxFailures) {
        // This failure is the one that reaches the limit: the burst that follows
        // is refused from memory instead of counting again (S23).
        this.rememberExhaustedAfterFailure(key, window, now);
      }
      return { kind: 'invalid' } as const;
    });
  }

  /** The `login_failed` row of a wrong password or an unknown user (S7). */
  private async appendFailure(
    key: LoginAttemptKey,
    businessId: string | null,
    at: Date,
  ): Promise<void> {
    await this.deps.audit.append({
      businessId,
      event: 'login_failed',
      actorUserId: null,
      username: key.username,
      address: key.address,
      occurredAt: at,
    });
  }

  /** The session of a verified, still-current user, in its own short unit (S13). */
  private async openSession(
    key: LoginAttemptKey,
    user: User,
    business: Business,
  ): Promise<LoginResult> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      // The row lock that makes the session safe (S13). It comes after the
      // throttle locks, never before (decision 0007), and only after the expensive
      // verification, so it never serialises two users.
      const locked = await this.deps.users.lockById(user.id);
      if (
        locked === undefined ||
        !locked.isActive ||
        locked.passwordHash !== user.passwordHash ||
        locked.role !== user.role ||
        locked.businessId !== business.id
      ) {
        // A revoking action committed while the password was verified: it was a
        // session of state that no longer exists. It costs the same 401 and the
        // same audit row as a wrong password (S3, S13).
        await this.appendFailure(key, user.businessId, now);
        return { kind: 'invalid' } as const;
      }

      const token = this.deps.tokens.create();
      await this.deps.sessions.create({
        businessId: business.id,
        userId: locked.id,
        tokenHash: token.hash,
        createdAt: now,
        lastUsedAt: now,
      });
      await this.deps.audit.append({
        businessId: business.id,
        event: 'login_succeeded',
        actorUserId: locked.id,
        username: key.username,
        address: key.address,
        occurredAt: now,
      });

      return {
        kind: 'ok',
        session: {
          user: toSessionUser(locked),
          business: { id: business.id, name: business.name },
        },
        token: token.value,
      } as const;
    });
  }

  /** One row per refused attempt, with no business when the username is unknown (S24). */
  private async recordThrottled(
    key: LoginAttemptKey,
    businessId: string | null,
    at: Date,
  ): Promise<void> {
    await this.deps.audit.append({
      businessId,
      event: 'attempt_throttled',
      actorUserId: null,
      username: key.username,
      address: key.address,
      occurredAt: at,
    });
  }
}
