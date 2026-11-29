import type { SessionResponse } from '@mipyme-os/contracts';
import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { BusinessRepository } from './ports/business.repository';
import type { SessionRepository } from './ports/session.repository';
import type { UserRepository } from './ports/user.repository';
import type { Clock } from '../domain/ports/clock.port';
import type { SessionTokenProvider } from '../domain/ports/session-token.port';
import type { SessionExpiryPolicy } from '../domain/session';
import { UnauthenticatedError } from '../domain/identity-errors';
import { isSessionExpired } from '../domain/session';
import { toSessionUser } from '../domain/user';

/**
 * What the guard attaches to a request, and what the endpoints use to answer
 * (S5): the business and the user come from the session, never from the body or
 * the URL.
 */
export interface AuthenticatedSession {
  readonly sessionId: string;
  readonly userId: string;
  readonly businessId: string;
}

export interface SessionServiceDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly users: UserRepository;
  readonly businesses: BusinessRepository;
  readonly sessions: SessionRepository;
  readonly tokens: SessionTokenProvider;
  readonly clock: Clock;
  readonly sessionPolicy: SessionExpiryPolicy;
}

/**
 * Reads the session cookie and decides whether it is still a live session (S4):
 * known hash, not revoked, inside the absolute limit and inside the idle limit.
 * Every accepted request refreshes the idle window.
 */
export const SESSION_SERVICE = Symbol('SessionService');

export class SessionService {
  constructor(private readonly deps: SessionServiceDependencies) {}

  async resolve(token: string): Promise<AuthenticatedSession | undefined> {
    return await this.deps.unitOfWork.run(async () => {
      const session = await this.deps.sessions.findByTokenHash(this.deps.tokens.hash(token));
      if (session === undefined || session.revokedAt !== null) {
        return undefined;
      }
      const now = this.deps.clock.now();
      if (isSessionExpired(session, this.deps.sessionPolicy, now)) {
        return undefined;
      }
      await this.deps.sessions.touchLastUsed(session.id, now);
      return {
        sessionId: session.id,
        userId: session.userId,
        businessId: session.businessId,
      };
    });
  }

  /** `GET /auth/session`: the signed-in user and its business (S4). */
  async current(identity: AuthenticatedSession): Promise<SessionResponse> {
    return await this.deps.unitOfWork.run(async () => {
      const user = await this.deps.users.findById(identity.userId);
      if (user === undefined || !user.isActive) {
        throw new UnauthenticatedError();
      }
      const business = await this.deps.businesses.findById(user.businessId);
      if (business === undefined) {
        throw new UnauthenticatedError();
      }
      return {
        user: toSessionUser(user),
        business: { id: business.id, name: business.name },
      };
    });
  }
}
