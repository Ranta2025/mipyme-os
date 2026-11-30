import type { LoginRequest, SessionResponse } from '@mipyme-os/contracts';
import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { AuditRepository } from './ports/audit.repository';
import type { BusinessRepository } from './ports/business.repository';
import type { LoginThrottleRepository } from './ports/login-throttle.repository';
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
import { DUMMY_PASSWORD_HASH } from '../domain/password';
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
  readonly throttleAttempts: LoginThrottleRepository;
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
 * answer the same `invalid` result, and every one of them spends exactly one
 * password verification — an unknown username verifies the fixed dummy hash — so
 * neither the body, the status nor the response time says which case it was (S3).
 *
 * The throttle is counted before anything is verified, and the count is taken
 * under the throttle locks of the username and the address: while the limit
 * holds, a correct password does not get in either, and a parallel burst cannot
 * pass the check more times than the limit because the check and the row that
 * records the failure are one atomic step. Serialising the check also means the
 * argon2 work happens with the lock held: a burst verifies at most as many
 * passwords as the limit allows.
 *
 * The lock order is the one of decision 0007: the throttle locks of the username
 * and the address first, the user row afterwards. The password is verified from
 * an unlocked read, so argon2 never serialises different users, and the row is
 * locked just before the session is stored, when every field the session depends
 * on is compared with the one that was verified. A revoking action (reset,
 * deactivation, role change) either commits before that lock and changes the
 * answer to `invalid`, or waits for it and revokes the new session in its own
 * unit: no session of older state survives it (S13).
 */
export const LOGIN_SERVICE = Symbol('LoginService');

export class LoginService {
  constructor(private readonly deps: LoginServiceDependencies) {}

  async login(input: LoginInput): Promise<LoginResult> {
    const username = normalizeUsername(input.username);
    const address = input.address;

    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      await this.deps.throttleAttempts.lock({ username, address });
      const failures = await this.deps.throttleAttempts.countFailures({
        username,
        address,
        since: throttleWindowStart(this.deps.throttle, now),
      });
      if (isThrottled(this.deps.throttle, failures)) {
        return { kind: 'throttled' };
      }

      const user = await this.deps.users.findByUsername(username);
      if (user === undefined) {
        // Same work as a real user: the dummy hash keeps the timing of an unknown
        // username indistinguishable from a wrong password (S3).
        await this.deps.passwordHasher.verify(DUMMY_PASSWORD_HASH, input.password);
        await this.recordFailure({ businessId: null, username, address, at: now });
        return { kind: 'invalid' };
      }

      // Verified before `isActive` is read, and regardless of it: an inactive user
      // costs the same verification and answers the same 401 (S3).
      const matches = await this.deps.passwordHasher.verify(user.passwordHash, input.password);
      if (!matches || !user.isActive) {
        await this.recordFailure({
          businessId: user.businessId,
          username,
          address,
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
          address,
          at: now,
        });
        return { kind: 'invalid' };
      }

      // The row lock that makes the session safe (S13). It comes after the
      // throttle locks, never before (decision 0007), and it is taken once the
      // expensive verification is done, so it never serialises two users.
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
        await this.recordFailure({
          businessId: user.businessId,
          username,
          address,
          at: now,
        });
        return { kind: 'invalid' };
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
        username,
        address,
        occurredAt: now,
      });

      return {
        kind: 'ok',
        session: {
          user: toSessionUser(locked),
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
