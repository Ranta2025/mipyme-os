import type { SetupRequest, SetupStatusResponse } from '@mipyme-os/contracts';
import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { AuditRepository } from './ports/audit.repository';
import type { BranchRepository } from './ports/branch.repository';
import type { BusinessRepository } from './ports/business.repository';
import type { SessionRepository } from './ports/session.repository';
import type { UserRepository } from './ports/user.repository';
import type { Clock } from '../domain/ports/clock.port';
import type { PasswordHasher } from '../domain/ports/password-hasher.port';
import type { SessionTokenProvider } from '../domain/ports/session-token.port';
import type { SessionExpiryPolicy } from '../domain/session';
import type { StartedSession } from './started-session';
import { MAIN_BRANCH_NAME } from '../domain/branch';
import { SetupAlreadyCompletedError } from '../domain/identity-errors';
import { toSessionUser } from '../domain/user';

/**
 * First run (S2): create the business and its owner in one unit of work and sign
 * the owner in.
 *
 * Two setups can run at the same time. Both may pass the "is this install
 * empty?" read, so the real decision is the database: the install unique
 * constraint lets exactly one business exist and the loser gets
 * `SetupAlreadyCompletedError`, which the interface turns into the 409 of the
 * contract. Nothing of the loser is left behind, because its whole unit rolls
 * back.
 *
 * The install is checked **before** hashing and the check is repeated inside the
 * unit (S25): a completed install answers 409 after one read instead of spending
 * ~100 ms of argon2 on a password nobody will store, and the second check is
 * what makes that first read harmless — a concurrent setup can win while this
 * one hashes, and then the unit's own read refuses it. The hash is still
 * computed outside the unit, so no transaction is held open for it.
 *
 * The unit also creates the business's main branch, named "Principal" and never
 * deactivatable, in the same transaction as the business and the owner (S36): a
 * business never exists without one active branch. The `setup` audit record
 * covers it, so no second branch event is written (S38).
 */
export interface SetupServiceDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly businesses: BusinessRepository;
  readonly branches: BranchRepository;
  readonly users: UserRepository;
  readonly sessions: SessionRepository;
  readonly audit: AuditRepository;
  readonly passwordHasher: PasswordHasher;
  readonly tokens: SessionTokenProvider;
  readonly clock: Clock;
  readonly sessionPolicy: SessionExpiryPolicy;
}

export const SETUP_SERVICE = Symbol('SetupService');

export class SetupService {
  constructor(private readonly deps: SetupServiceDependencies) {}

  /** `GET /setup/status`: public, and cheap enough to run on every load. */
  async status(): Promise<SetupStatusResponse> {
    const total = await this.deps.unitOfWork.run(async () => await this.deps.businesses.count());
    return { setupRequired: total === 0 };
  }

  /** `POST /setup`: businesses plus owner, signed in, or nothing at all. */
  async setup(request: SetupRequest): Promise<StartedSession> {
    // The cheap read that keeps a completed install from paying for a hash (S25).
    if (await this.installHasBusiness()) {
      throw new SetupAlreadyCompletedError();
    }

    const passwordHash = await this.deps.passwordHasher.hash(request.password);

    return await this.deps.unitOfWork.run(async () => {
      // The same check again, inside the unit: a concurrent setup may have created
      // the business while this one hashed, and then this is the read that
      // refuses it. The unique constraint is still the last word.
      if ((await this.deps.businesses.count()) > 0) {
        throw new SetupAlreadyCompletedError();
      }

      const business = await this.deps.businesses.create({ name: request.businessName });
      await this.deps.branches.create({
        businessId: business.id,
        name: MAIN_BRANCH_NAME,
        address: null,
        phone: null,
        isMain: true,
      });
      const owner = await this.deps.users.create({
        businessId: business.id,
        fullName: request.ownerFullName,
        username: request.username,
        passwordHash,
        role: 'owner',
        isActive: true,
      });

      const now = this.deps.clock.now();
      const token = this.deps.tokens.create();
      await this.deps.sessions.create({
        businessId: business.id,
        userId: owner.id,
        tokenHash: token.hash,
        createdAt: now,
        lastUsedAt: now,
      });
      await this.deps.audit.append({
        businessId: business.id,
        event: 'setup',
        actorUserId: owner.id,
        username: request.username,
        address: null,
        occurredAt: now,
      });

      return {
        session: {
          user: toSessionUser(owner),
          business: { id: business.id, name: business.name },
        },
        token: token.value,
      };
    });
  }

  /** Whether the install already holds its one business, read in its own unit. */
  private async installHasBusiness(): Promise<boolean> {
    return await this.deps.unitOfWork.run(async () => (await this.deps.businesses.count()) > 0);
  }
}
