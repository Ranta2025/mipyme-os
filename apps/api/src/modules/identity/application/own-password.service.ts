import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { AuditRepository } from './ports/audit.repository';
import type { LoginThrottleRepository } from './ports/login-throttle.repository';
import type { SessionRevocationRepository } from './ports/session-revocation.repository';
import type { UserManagementRepository } from './ports/user-management.repository';
import type { AuthenticatedSession } from './session.service';
import {
  isThrottled,
  throttleWindowStart,
  type LoginThrottlePolicy,
} from '../domain/login-throttle';
import { UnauthenticatedError } from '../domain/identity-errors';
import type { Clock } from '../domain/ports/clock.port';
import type { PasswordHasher } from '../domain/ports/password-hasher.port';
import { normalizeUsername } from '../domain/username';

/**
 * Own password change (S13, S14, S22).
 *
 * The current password proves the session belongs to the person changing it. A
 * wrong one changes nothing and is counted in the same per-username and
 * per-address window as a failed login, under the same advisory locks: the lock,
 * the count, the verification and the failure row happen in one unit, so a
 * parallel burst cannot verify more passwords than the limit allows (S22).
 *
 * A success keeps the session that made the request and revokes the others, and
 * both the hash and the audit row are written in that same unit (S13, S16).
 * Nothing here writes, logs or returns the password (S6, S15).
 *
 * The lock order is the one of decision 0007: the throttle locks of the username
 * and the address first, the own row afterwards. The row is read without a lock
 * to learn the username, and it is locked again after the throttle, so this path
 * never holds a row while waiting for a throttle lock — the reverse order is the
 * deadlock with a login of the same user (S13, S14).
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

export class OwnPasswordService {
  constructor(private readonly deps: OwnPasswordServiceDependencies) {}

  async change(input: ChangeOwnPasswordInput): Promise<OwnPasswordResult> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      // Read, not locked: the throttle keys on the username, and the throttle
      // locks are taken before any row lock (decision 0007).
      const current = await this.deps.users.findInBusiness(
        input.identity.userId,
        input.identity.businessId,
      );
      if (current === undefined || !current.isActive) {
        throw new UnauthenticatedError();
      }

      const username = normalizeUsername(current.username);
      await this.deps.throttleAttempts.lock({ username, address: input.address });
      const failures = await this.deps.throttleAttempts.countFailures({
        username,
        address: input.address,
        since: throttleWindowStart(this.deps.throttle, now),
      });
      if (isThrottled(this.deps.throttle, failures)) {
        return { kind: 'throttled' };
      }

      // Re-read under the row lock: the hash verified below is the one still
      // stored, so a password reset committed while this request waited cannot
      // be confirmed with a proof of the old password.
      const [actor] = await this.deps.users.lockByIds([input.identity.userId]);
      if (
        actor === undefined ||
        !actor.isActive ||
        actor.businessId !== input.identity.businessId
      ) {
        throw new UnauthenticatedError();
      }

      const matches = await this.deps.passwordHasher.verify(
        actor.passwordHash,
        input.currentPassword,
      );
      if (!matches) {
        // Committed on purpose: the failure feeds the throttle and the trail.
        await this.deps.audit.append({
          businessId: actor.businessId,
          event: 'password_change_failed',
          actorUserId: actor.id,
          targetUserId: actor.id,
          username,
          address: input.address,
          occurredAt: now,
        });
        return { kind: 'wrong' };
      }

      const passwordHash = await this.deps.passwordHasher.hash(input.newPassword);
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
        username,
        address: input.address,
        occurredAt: now,
      });
      return { kind: 'ok' };
    });
  }
}
