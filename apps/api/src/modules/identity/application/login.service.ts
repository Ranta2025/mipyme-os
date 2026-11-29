import type { LoginRequest, SessionResponse } from '@mipyme-os/contracts';
import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { AuditRepository } from './ports/audit.repository';
import type { BusinessRepository } from './ports/business.repository';
import type { SessionRepository } from './ports/session.repository';
import type { UserRepository } from './ports/user.repository';
import type { Clock } from '../domain/ports/clock.port';
import type { PasswordHasher } from '../domain/ports/password-hasher.port';
import type { SessionTokenProvider } from '../domain/ports/session-token.port';
import type { SessionExpiryPolicy } from '../domain/session';
import {
  isThrottled,
  throttleWindowStart,
  type LoginThrottlePolicy,
} from '../domain/login-throttle';
import { normalizeUsername } from '../domain/username';
import { toSessionUser } from '../domain/user';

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
 * Login (S3).
 *
 * A wrong user, a wrong password and an inactive user take different paths but
 * answer the same `invalid` result, so the client cannot tell them apart. The
 * throttle is counted before the user is even read: while the limit holds, a
 * correct password does not get in either.
 */
export const LOGIN_SERVICE = Symbol('LoginService');

export class LoginService {
  constructor(private readonly deps: LoginServiceDependencies) {}

  async login(input: LoginInput): Promise<LoginResult> {
    const username = normalizeUsername(input.username);

    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const failures = await this.deps.audit.countRecentFailedLogins({
        username,
        address: input.address,
        since: throttleWindowStart(this.deps.throttle, now),
      });
      if (isThrottled(this.deps.throttle, failures)) {
        return { kind: 'throttled' };
      }

      const user = await this.deps.users.findByUsername(username);
      if (user === undefined) {
        await this.recordFailure({ businessId: null, username, address: input.address, at: now });
        return { kind: 'invalid' };
      }

      const matches =
        user.isActive && (await this.deps.passwordHasher.verify(user.passwordHash, input.password));
      if (!matches) {
        await this.recordFailure({
          businessId: user.businessId,
          username,
          address: input.address,
          at: now,
        });
        return { kind: 'invalid' };
      }

      const business = await this.deps.businesses.findById(user.businessId);
      if (business === undefined) {
        // A user without its business cannot sign in; it is not a credential
        // problem, but the client must not learn that from a 500 envelope.
        await this.recordFailure({
          businessId: user.businessId,
          username,
          address: input.address,
          at: now,
        });
        return { kind: 'invalid' };
      }

      const token = this.deps.tokens.create();
      await this.deps.sessions.create({
        businessId: business.id,
        userId: user.id,
        tokenHash: token.hash,
        createdAt: now,
        lastUsedAt: now,
      });
      await this.deps.audit.append({
        businessId: business.id,
        event: 'login_succeeded',
        actorUserId: user.id,
        username,
        address: input.address,
        occurredAt: now,
      });

      return {
        kind: 'ok',
        session: {
          user: toSessionUser(user),
          business: { id: business.id, name: business.name },
        },
        token: token.value,
      };
    });
  }

  private async recordFailure(input: {
    readonly businessId: string | null;
    readonly username: string;
    readonly address: string;
    readonly at: Date;
  }): Promise<void> {
    await this.deps.audit.append({
      businessId: input.businessId,
      event: 'login_failed',
      actorUserId: null,
      username: input.username,
      address: input.address,
      occurredAt: input.at,
    });
  }
}
