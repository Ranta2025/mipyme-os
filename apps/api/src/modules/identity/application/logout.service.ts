import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { AuthenticatedSession } from './session.service';
import type { AuditRepository } from './ports/audit.repository';
import type { SessionRepository } from './ports/session.repository';
import type { Clock } from '../domain/ports/clock.port';

/**
 * Logout (S4, S7): the session row is revoked and the audit record is appended in
 * the same unit, so a logout can never look recorded without being revoked (or
 * the other way round).
 */
export interface LogoutServiceDependencies {
  readonly unitOfWork: UnitOfWork;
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
