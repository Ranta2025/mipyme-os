import type { UserRole, UserSummary } from '@mipyme-os/contracts';
import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { AuditRepository } from './ports/audit.repository';
import type { SessionRevocationRepository } from './ports/session-revocation.repository';
import type { UserManagementRepository } from './ports/user-management.repository';
import type { AuthenticatedSession } from './session.service';
import type { Clock } from '../domain/ports/clock.port';
import type { PasswordHasher } from '../domain/ports/password-hasher.port';
import {
  ForbiddenError,
  OwnPasswordViaManagerError,
  OwnerImmutableError,
  SelfManagementError,
  UnauthenticatedError,
  UserNotFoundError,
} from '../domain/identity-errors';
import {
  assertMayAssignRole,
  assertMayManageTarget,
  hasPermission,
} from '../domain/permissions';
import type { User } from '../domain/user';
import { toUserSummary } from '../domain/user';
import { normalizeUsername } from '../domain/username';

/**
 * User management (S10, S11, S19-S21).
 *
 * Every operation is one unit of work: the actor is read again from the database
 * inside that unit — with its role and active state, never from the session — and
 * both the actor and the target row are locked in id order. A manager deactivated
 * or demoted by a concurrent request therefore cannot complete a change with the
 * old permissions, and two managers editing each other cannot deadlock (S19).
 *
 * The audit rows are appended in the same unit as the change they describe, and
 * the sessions of the target are revoked there too (S13, S16). Nothing here
 * writes, logs or returns a password or a hash (S6, S15).
 */
export const USER_MANAGEMENT_SERVICE = Symbol('UserManagementService');

export interface UserManagementServiceDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly users: UserManagementRepository;
  readonly sessions: SessionRevocationRepository;
  readonly audit: AuditRepository;
  readonly passwordHasher: PasswordHasher;
  readonly clock: Clock;
}

export interface CreateUserInput {
  readonly fullName: string;
  /** Already validated and normalized (S3). */
  readonly username: string;
  readonly role: UserRole;
  readonly password: string;
}

export interface UpdateUserInput {
  readonly fullName: string;
  readonly role: UserRole;
}

export class UserManagementService {
  constructor(private readonly deps: UserManagementServiceDependencies) {}

  /** `GET /users`: every user of the business, ordered by full name (S20). */
  async list(identity: AuthenticatedSession): Promise<readonly UserSummary[]> {
    return await this.deps.unitOfWork.run(async () => {
      // A read does not lock rows: the actor is read from the database so a
      // demotion or a deactivation is visible here, but a list waits for nobody.
      const actor = await this.deps.users.findInBusiness(identity.userId, identity.businessId);
      if (actor === undefined || !actor.isActive || !hasPermission(actor.role, 'viewUserList')) {
        throw new ForbiddenError();
      }
      const users = await this.deps.users.list({ businessId: actor.businessId });
      return users.map(toUserSummary);
    });
  }

  /** `POST /users`: create with the initial password the manager typed (S10, S15). */
  async create(identity: AuthenticatedSession, input: CreateUserInput): Promise<UserSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await this.requireActor(identity);
      assertMayAssignRole(actor.role, input.role);

      // The hash happens after the permission check, so a refused request never
      // spends argon2 on a password it will not store.
      const passwordHash = await this.deps.passwordHasher.hash(input.password);
      const username = normalizeUsername(input.username);
      const created = await this.deps.users.createUser({
        businessId: actor.businessId,
        fullName: input.fullName.trim(),
        username,
        passwordHash,
        role: input.role,
        isActive: true,
      });
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: 'user_created',
        actorUserId: actor.id,
        targetUserId: created.id,
        username: created.username,
        address: null,
        occurredAt: now,
      });
      return toUserSummary(created);
    });
  }

  /** `PATCH /users/:id`: full name and role, audited per field that changed (S16). */
  async update(
    identity: AuthenticatedSession,
    targetId: string,
    input: UpdateUserInput,
  ): Promise<UserSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const { actor, target } = await this.lockActorAndTarget(identity, targetId);

      if (target.role === 'owner') {
        // The owner is only reachable for its own full name (S11).
        if (target.id !== actor.id) {
          throw new OwnerImmutableError();
        }
        if (input.role !== 'owner') {
          throw new SelfManagementError();
        }
      } else {
        assertMayManageTarget(actor, target);
      }

      const nameChanged = input.fullName !== target.fullName;
      const roleChanged = input.role !== target.role;
      if (roleChanged && target.role !== 'owner') {
        assertMayAssignRole(actor.role, input.role);
      }
      if (!nameChanged && !roleChanged) {
        return toUserSummary(target);
      }

      const updated = await this.deps.users.updateNameAndRole({
        id: target.id,
        businessId: actor.businessId,
        fullName: input.fullName.trim(),
        role: input.role,
      });
      if (updated === undefined) {
        throw new UserNotFoundError();
      }

      if (nameChanged) {
        await this.deps.audit.append({
          businessId: actor.businessId,
          event: 'user_name_changed',
          actorUserId: actor.id,
          targetUserId: target.id,
          username: target.username,
          address: null,
          occurredAt: now,
        });
      }
      if (roleChanged) {
        await this.deps.audit.append({
          businessId: actor.businessId,
          event: 'user_role_changed',
          actorUserId: actor.id,
          targetUserId: target.id,
          username: target.username,
          address: null,
          occurredAt: now,
          oldRole: target.role,
          newRole: input.role,
        });
        // A new role takes effect at once: every session of the target dies (S13).
        await this.deps.sessions.revokeAllForUser({ userId: target.id, at: now });
      }
      return toUserSummary(updated);
    });
  }

  /** `POST /users/:id/deactivate`: idempotent, audited once (S13, S16, S21). */
  async deactivate(identity: AuthenticatedSession, targetId: string): Promise<UserSummary> {
    return await this.setActive(identity, targetId, false);
  }

  /** `POST /users/:id/reactivate`: idempotent, audited once (S16, S21). */
  async reactivate(identity: AuthenticatedSession, targetId: string): Promise<UserSummary> {
    return await this.setActive(identity, targetId, true);
  }

  /** `POST /users/:id/password`: a manager types the new password (S15). */
  async resetPassword(
    identity: AuthenticatedSession,
    targetId: string,
    password: string,
  ): Promise<void> {
    await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const { actor, target } = await this.lockActorAndTarget(identity, targetId);
      if (target.id === actor.id) {
        throw new OwnPasswordViaManagerError();
      }
      if (target.role === 'owner') {
        throw new OwnerImmutableError();
      }
      assertMayManageTarget(actor, target);

      const passwordHash = await this.deps.passwordHasher.hash(password);
      await this.deps.users.setPasswordHash({
        id: target.id,
        businessId: actor.businessId,
        passwordHash,
      });
      await this.deps.sessions.revokeAllForUser({ userId: target.id, at: now });
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: 'user_password_reset',
        actorUserId: actor.id,
        targetUserId: target.id,
        username: target.username,
        address: null,
        occurredAt: now,
      });
    });
  }

  private async setActive(
    identity: AuthenticatedSession,
    targetId: string,
    isActive: boolean,
  ): Promise<UserSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const { actor, target } = await this.lockActorAndTarget(identity, targetId);
      if (target.id === actor.id) {
        throw new SelfManagementError();
      }
      if (target.role === 'owner') {
        throw new OwnerImmutableError();
      }
      assertMayManageTarget(actor, target);

      if (target.isActive === isActive) {
        // Repeating the action succeeds without a second audit row (S21).
        return toUserSummary(target);
      }

      const updated = await this.deps.users.setActive({
        id: target.id,
        businessId: actor.businessId,
        isActive,
      });
      if (updated === undefined) {
        throw new UserNotFoundError();
      }
      if (!isActive) {
        await this.deps.sessions.revokeAllForUser({ userId: target.id, at: now });
      }
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: isActive ? 'user_reactivated' : 'user_deactivated',
        actorUserId: actor.id,
        targetUserId: target.id,
        username: target.username,
        address: null,
        occurredAt: now,
      });
      return toUserSummary(updated);
    });
  }

  /** The actor of the session, read from the database inside the unit (S12). */
  private async requireActor(identity: AuthenticatedSession): Promise<User> {
    const [actor] = await this.deps.users.lockByIds([identity.userId]);
    if (
      actor === undefined ||
      !actor.isActive ||
      actor.id !== identity.userId ||
      actor.businessId !== identity.businessId
    ) {
      throw new UnauthenticatedError();
    }
    return actor;
  }

  /**
   * Locks the actor and the target in one statement, ascending id, so a manager
   * acting on the other manager cannot deadlock with the reverse request (S19).
   */
  private async lockActorAndTarget(
    identity: AuthenticatedSession,
    targetId: string,
  ): Promise<{ readonly actor: User; readonly target: User }> {
    const rows = await this.deps.users.lockByIds(
      targetId === identity.userId ? [identity.userId] : [identity.userId, targetId],
    );
    const actor = rows.find((candidate) => candidate.id === identity.userId);
    if (
      actor === undefined ||
      !actor.isActive ||
      actor.businessId !== identity.businessId
    ) {
      throw new UnauthenticatedError();
    }
    const target = rows.find((candidate) => candidate.id === targetId);
    if (target === undefined || target.businessId !== actor.businessId) {
      // A user of another business is indistinguishable from a missing one (S12).
      throw new UserNotFoundError();
    }
    return { actor, target };
  }
}
