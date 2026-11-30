import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { AuthenticatedSession } from './session.service';
import type { AuditRepository } from './ports/audit.repository';
import type { SessionRepository } from './ports/session.repository';
import type { UserManagementRepository } from './ports/user-management.repository';
import type { Clock } from '../domain/ports/clock.port';

/**
 * Logout (S4, S7): the session row is revoked and the audit record is appended in
 * the same unit, so a logout can never look recorded without being revoked (or
 * the other way round).
 *
 * The lock order is decision 0007's: the `identity_user` row first, in id order,
 * and the session row afterwards (S28). The audit insert takes a key share on the
 * user row, so revoking the session first would hold the session while waiting for
 * the user row — the other half of the cycle a deactivation, a role change or a
 * password reset closes by locking the user rows and then revoking the sessions.
 * With both paths taking the user row first, a logout that races one of them
 * waits and finishes, and no session survives it.
 */
export interface LogoutServiceDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly users: UserManagementRepository;
  readonly sessions: SessionRepository;
  readonly audit: AuditRepository;
  readonly clock: Clock;
}

export const LOGOUT_SERVICE = Symbol('LogoutService');

export class LogoutService {
  constructor(private readonly deps: LogoutServiceDependencies) {}

  async logout(identity: AuthenticatedSession): Promise<void> {
    await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      // The row the audit record points at, locked before the session row
      // (decision 0007, S28). It is not re-validated: logout only needs the lock,
      // and a session of a user that no longer exists has nothing to wait for.
      await this.deps.users.lockByIds([identity.userId]);
      await this.deps.sessions.revoke(identity.sessionId, now);
      await this.deps.audit.append({
        businessId: identity.businessId,
        event: 'logout',
        actorUserId: identity.userId,
        username: null,
        address: null,
        occurredAt: now,
      });
    });
  }
}
