import type { LoginRequest, SessionResponse } from '@mipyme-os/contracts';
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
import { isThrottled, throttleWindowStart, type LoginThrottlePolicy } from '../domain/login-throttle';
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
 * 1. **Reserve.** One unit takes the throttle locks of the username and the
 *    address, counts the failures of the window and reserves an admission slot
 *    for this attempt (S23). When the limit is reached, or every slot of the
 *    budget is already verifying, the same unit writes the `attempt_throttled`
 *    row (S24) and the answer is 429 — no argon2, no waiting for a lock.
 * 2. **Verify.** argon2 runs with no transaction open and no row locked, so a
 *    burst never holds a pooled connection while it hashes.
 * 3. **Decide.** A failure re-counts under the throttle locks and records
 *    `login_failed`, or `attempt_throttled` if another attempt of the window used
 *    the last slot meanwhile (so the limit is never exceeded). A success locks
 *    its own row and compares what it verified with the row, so a revoking action
 *    (reset, deactivation, role change) either commits before that lock and turns
 *    the answer into `invalid`, or waits for it and revokes the new session in its
 *    own unit: no session of older state survives it (S13).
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
  }

  /**
   * The reservation: throttle locks, the failure count and the admission slot in
   * one short unit, with the user and its business read in the same unit (two
   * indexed reads, no lock). No argon2 runs here (S23).
   */
  private async admit(key: LoginAttemptKey): Promise<Admission> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const user = await this.deps.users.findByUsername(key.username);
      const business =
        user === undefined ? undefined : await this.deps.businesses.findById(user.businessId);
      const businessId = user?.businessId ?? null;

      // A burst that already occupies the whole budget is refused without even
      // touching the database locks: the answer is quick and the pool stays free
      // for the requests that are not part of it (S23).
      if (this.isSaturated(key)) {
        await this.recordThrottled(key, businessId, now);
        return { kind: 'throttled' } as const;
      }

      await this.deps.throttleAttempts.lock(key);
      const failures = await this.deps.throttleAttempts.countFailures({
        ...key,
        since: throttleWindowStart(this.deps.throttle, now),
      });
      const slot = isThrottled(this.deps.throttle, failures)
        ? undefined
        : this.deps.admissions.reserve(key, this.deps.throttle.maxFailures - failures);
      if (slot === undefined) {
        await this.recordThrottled(key, businessId, now);
        return { kind: 'throttled' } as const;
      }

      return { kind: 'admitted', slot, user, business } as const;
    });
  }

  /** Whether every admission slot of the budget is already verifying (S23). */
  private isSaturated(key: LoginAttemptKey): boolean {
    return this.deps.admissions.inFlight(key) >= this.deps.throttle.maxFailures;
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
      await this.deps.throttleAttempts.lock(key);
      const failures = await this.deps.throttleAttempts.countFailures({
        ...key,
        since: throttleWindowStart(this.deps.throttle, now),
      });
      if (isThrottled(this.deps.throttle, failures)) {
        await this.recordThrottled(key, businessId, now);
        return { kind: 'throttled' } as const;
      }

      await this.deps.audit.append({
        businessId,
        event: 'login_failed',
        actorUserId: null,
        username: key.username,
        address: key.address,
        occurredAt: now,
      });
      return { kind: 'invalid' } as const;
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
        await this.deps.audit.append({
          businessId: user.businessId,
          event: 'login_failed',
          actorUserId: null,
          username: key.username,
          address: key.address,
          occurredAt: now,
        });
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
