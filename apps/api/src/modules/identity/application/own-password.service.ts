import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { AuditRepository } from './ports/audit.repository';
import type { LoginAdmission, LoginAdmissionRepository } from './ports/login-admission.repository';
import type { LoginAttemptKey, LoginThrottleRepository } from './ports/login-throttle.repository';
import type { SessionRevocationRepository } from './ports/session-revocation.repository';
import type { UserManagementRepository } from './ports/user-management.repository';
import type { AuthenticatedSession } from './session.service';
import { isThrottled, throttleWindowStart, type LoginThrottlePolicy } from '../domain/login-throttle';
import { UnauthenticatedError } from '../domain/identity-errors';
import type { Clock } from '../domain/ports/clock.port';
import type { PasswordHasher } from '../domain/ports/password-hasher.port';
import { normalizeUsername } from '../domain/username';
import type { User } from '../domain/user';

/**
 * Own password change (S13, S14, S22, S23).
 *
 * The current password proves the session belongs to the person changing it. A
 * wrong one changes nothing and is counted in the same per-username and
 * per-address window as a failed login, under the same advisory locks: reserve,
 * then verify — the lock, the count and the failure row are short units, so a
 * parallel burst cannot verify more passwords than the limit and no transaction
 * or pooled connection is held while argon2 runs (S23).
 *
 * The four steps:
 *
 * 1. **Reserve.** Its own row (unlocked) to learn the username, then the throttle
 *    locks, the count and an admission slot. A saturated window writes
 *    `attempt_throttled` and answers 429 without verifying anything (S24).
 * 2. **Verify** the current password, and **hash** the new one, with no unit of
 *    work open.
 * 3. **Write.** One short unit locks the own row and compares the stored hash with
 *    the one that was verified: a reset committed meanwhile is a `401` like any
 *    ended session, never a proof of an old password (S13).
 * 4. A wrong current password writes `password_change_failed` (or
 *    `attempt_throttled` when the last slot of the window went to another attempt)
 *    in its own short unit.
 *
 * A success keeps the session that made the request and revokes the others, and
 * both the hash and the audit row are written in that same unit (S13, S16).
 * Nothing here writes, logs or returns the password (S6, S15). The lock order is
 * the one of decision 0007: the throttle locks of the username and the address
 * first, the own row afterwards, and never the reverse.
 */
export const OWN_PASSWORD_SERVICE = Symbol('OwnPasswordService');

export type OwnPasswordResult =
  | { readonly kind: 'ok' }
  | { readonly kind: 'wrong' }
  | { readonly kind: 'throttled' };

export interface OwnPasswordServiceDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly users: UserManagementRepository;
  readonly sessions: SessionRevocationRepository;
  readonly audit: AuditRepository;
  readonly throttleAttempts: LoginThrottleRepository;
  readonly admissions: LoginAdmissionRepository;
  readonly passwordHasher: PasswordHasher;
  readonly clock: Clock;
  readonly throttle: LoginThrottlePolicy;
}

export interface ChangeOwnPasswordInput {
  readonly identity: AuthenticatedSession;
  readonly currentPassword: string;
  readonly newPassword: string;
  /** Address of the request, for the per-address throttle (S3). */
  readonly address: string;
}

/** What the reservation phase learned, for the phases that follow it. */
type Admission =
  | { readonly kind: 'throttled' }
  | {
      readonly kind: 'admitted';
      readonly slot: LoginAdmission;
      readonly actor: User;
      readonly key: LoginAttemptKey;
    };

export class OwnPasswordService {
  constructor(private readonly deps: OwnPasswordServiceDependencies) {}

  async change(input: ChangeOwnPasswordInput): Promise<OwnPasswordResult> {
    const admission = await this.admit(input);
    if (admission.kind === 'throttled') {
      return { kind: 'throttled' };
    }

    try {
      const matches = await this.deps.passwordHasher.verify(
        admission.actor.passwordHash,
        input.currentPassword,
      );
      if (!matches) {
        return await this.recordFailure(admission, input.address);
      }
      const passwordHash = await this.deps.passwordHasher.hash(input.newPassword);
      return await this.store(admission, input, passwordHash);
    } finally {
      admission.slot.release();
    }
  }

  /**
   * The reservation (S23, S24).
   *
   * The own row is read **without** a lock first: the throttle keys on the
   * username and the throttle locks come before any row lock (decision 0007).
   */
  private async admit(input: ChangeOwnPasswordInput): Promise<Admission> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await this.deps.users.findInBusiness(
        input.identity.userId,
        input.identity.businessId,
      );
      if (actor === undefined || !actor.isActive) {
        throw new UnauthenticatedError();
      }

      const key: LoginAttemptKey = {
        username: normalizeUsername(actor.username),
        address: input.address,
      };
      if (this.isSaturated(key)) {
        await this.recordThrottled(actor, key, now);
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
        await this.recordThrottled(actor, key, now);
        return { kind: 'throttled' } as const;
      }

      return { kind: 'admitted', slot, actor, key } as const;
    });
  }

  private isSaturated(key: LoginAttemptKey): boolean {
    return this.deps.admissions.inFlight(key) >= this.deps.throttle.maxFailures;
  }

  /**
   * The new hash, the revocation and the audit row in one short unit, with the
   * own row locked: the hash is stored only if it is still the one whose current
   * password was proven (S13, S23).
   */
  private async store(
    admission: Extract<Admission, { kind: 'admitted' }>,
    input: ChangeOwnPasswordInput,
    passwordHash: string,
  ): Promise<OwnPasswordResult> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const [actor] = await this.deps.users.lockByIds([input.identity.userId]);
      if (
        actor === undefined ||
        !actor.isActive ||
        actor.businessId !== input.identity.businessId ||
        actor.passwordHash !== admission.actor.passwordHash
      ) {
        // The password was reset or the account deactivated while this request
        // verified: the proof is of state that no longer exists (S13, S14).
        throw new UnauthenticatedError();
      }

      await this.deps.users.setPasswordHash({
        id: actor.id,
        businessId: actor.businessId,
        passwordHash,
      });
      await this.deps.sessions.revokeAllForUser({
        userId: actor.id,
        at: now,
        exceptSessionId: input.identity.sessionId,
      });
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: 'own_password_changed',
        actorUserId: actor.id,
        targetUserId: actor.id,
        username: admission.key.username,
        address: input.address,
        occurredAt: now,
      });
      return { kind: 'ok' } as const;
    });
  }

  /** The failure row of a wrong current password, in its own short unit (S22, S24). */
  private async recordFailure(
    admission: Extract<Admission, { kind: 'admitted' }>,
    address: string,
  ): Promise<OwnPasswordResult> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const key: LoginAttemptKey = { username: admission.key.username, address };
      await this.deps.throttleAttempts.lock(key);
      const failures = await this.deps.throttleAttempts.countFailures({
        ...key,
        since: throttleWindowStart(this.deps.throttle, now),
      });
      if (isThrottled(this.deps.throttle, failures)) {
        await this.recordThrottled(admission.actor, key, now);
        return { kind: 'throttled' } as const;
      }

      // Committed on purpose: the failure feeds the throttle and the trail.
      await this.deps.audit.append({
        businessId: admission.actor.businessId,
        event: 'password_change_failed',
        actorUserId: admission.actor.id,
        targetUserId: admission.actor.id,
        username: key.username,
        address: key.address,
        occurredAt: now,
      });
      return { kind: 'wrong' } as const;
    });
  }

  /** One row per refused attempt, never counted by the throttle (S24). */
  private async recordThrottled(
    actor: User,
    key: LoginAttemptKey,
    at: Date,
  ): Promise<void> {
    await this.deps.audit.append({
      businessId: actor.businessId,
      event: 'attempt_throttled',
      actorUserId: actor.id,
      targetUserId: actor.id,
      username: key.username,
      address: key.address,
      occurredAt: at,
    });
  }
}
