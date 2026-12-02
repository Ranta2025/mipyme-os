import type { BranchSummary } from '@mipyme-os/contracts';
import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { AuditRepository } from './ports/audit.repository';
import type { BranchRepository } from './ports/branch.repository';
import type { Branch } from '../domain/branch';
import type { UserManagementRepository } from './ports/user-management.repository';
import type { AuthenticatedSession } from './session.service';
import type { Clock } from '../domain/ports/clock.port';
import {
  ForbiddenError,
  BranchNotFoundError,
  UnauthenticatedError,
} from '../domain/identity-errors';
import {
  assertBranchCanBeDeactivated,
  normalizeBranchName,
  normalizeOptionalBranchText,
  toBranchSummary,
} from '../domain/branch';
import { hasPermission } from '../domain/permissions';
import type { User } from '../domain/user';

/**
 * Branches of the session's business (S35, S37, S38).
 *
 * Every operation runs in one unit of work: the actor is read again from the
 * database — its role and active state, never from the session — so a manager
 * demoted or deactivated concurrently cannot complete the action (S19, S12).
 *
 * The edit and the two state actions take the **branch row first and the actor
 * row afterwards** (decision 0007). That is the whole lock surface of this
 * feature: the branch row serializes two managers acting on the same branch, and
 * the actor row makes the permission check and its change one step. No admission
 * lock is taken here (those belong to the login and own-password paths), and no
 * row of `identity_user` other than the actor's is touched, so no other path can
 * close a cycle with this one.
 *
 * Creating, editing, deactivating and reactivating append their audit row in the
 * same unit as the change, with the actor and the branch it is about (S38). The
 * branch setup creates has no row of its own: the `setup` record covers it.
 */
export const BRANCH_SERVICE = Symbol('BranchService');

export interface BranchServiceDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly branches: BranchRepository;
  readonly users: UserManagementRepository;
  readonly audit: AuditRepository;
  readonly clock: Clock;
}

export interface CreateBranchInput {
  readonly name: string;
  readonly address: string | null;
  readonly phone: string | null;
}

export type UpdateBranchInput = CreateBranchInput;

export class BranchService {
  constructor(private readonly deps: BranchServiceDependencies) {}

  /** `GET /branches`: the branches of the session's business (S37). */
  async list(identity: AuthenticatedSession): Promise<readonly BranchSummary[]> {
    return await this.deps.unitOfWork.run(async () => {
      const actor = await this.requireActor(identity, 'viewBranchList');
      const branches = await this.deps.branches.list(actor.businessId);
      return branches.map(toBranchSummary);
    });
  }

  /** `POST /branches`: a new (non-main) branch, audited in the same unit (S37, S38). */
  async create(identity: AuthenticatedSession, input: CreateBranchInput): Promise<BranchSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await this.lockActor(identity);
      this.assertPermission(actor, 'manageBranches');

      const created = await this.deps.branches.create({
        businessId: actor.businessId,
        name: normalizeBranchName(input.name),
        address: normalizeOptionalBranchText(input.address ?? ''),
        phone: normalizeOptionalBranchText(input.phone ?? ''),
        isMain: false,
      });
      await this.appendAudit(actor, created, 'branch_created', now);
      return toBranchSummary(created);
    });
  }

  /** `PATCH /branches/:id`: name, address and phone, audited when something changed (S35). */
  async update(
    identity: AuthenticatedSession,
    branchId: string,
    input: UpdateBranchInput,
  ): Promise<BranchSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const { actor, branch } = await this.lockBranchAndActor(identity, branchId);
      this.assertPermission(actor, 'manageBranches');

      const name = normalizeBranchName(input.name);
      const address = normalizeOptionalBranchText(input.address ?? '');
      const phone = normalizeOptionalBranchText(input.phone ?? '');
      if (name === branch.name && address === branch.address && phone === branch.phone) {
        // Repeating the same edit succeeds without a second audit row.
        return toBranchSummary(branch);
      }

      const updated = await this.deps.branches.update({
        id: branch.id,
        businessId: actor.businessId,
        name,
        address,
        phone,
      });
      if (updated === undefined) {
        throw new BranchNotFoundError();
      }
      await this.appendAudit(actor, updated, 'branch_updated', now);
      return toBranchSummary(updated);
    });
  }

  /** `POST /branches/:id/deactivate`: the main branch can never be deactivated (S35). */
  async deactivate(identity: AuthenticatedSession, branchId: string): Promise<BranchSummary> {
    return await this.setActive(identity, branchId, false);
  }

  /** `POST /branches/:id/reactivate`: idempotent, audited once (S35, S38). */
  async reactivate(identity: AuthenticatedSession, branchId: string): Promise<BranchSummary> {
    return await this.setActive(identity, branchId, true);
  }

  private async setActive(
    identity: AuthenticatedSession,
    branchId: string,
    isActive: boolean,
  ): Promise<BranchSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const { actor, branch } = await this.lockBranchAndActor(identity, branchId);
      this.assertPermission(actor, 'manageBranches');

      if (branch.isActive === isActive) {
        // Repeating the action succeeds without a second audit row.
        return toBranchSummary(branch);
      }
      if (!isActive) {
        // The database refuses it too (`branch_main_active_check`); here it is
        // what turns the refusal into the 409 of the contract.
        assertBranchCanBeDeactivated(branch);
      }

      const updated = await this.deps.branches.setActive({
        id: branch.id,
        businessId: actor.businessId,
        isActive,
      });
      if (updated === undefined) {
        throw new BranchNotFoundError();
      }
      await this.appendAudit(
        actor,
        updated,
        isActive ? 'branch_reactivated' : 'branch_deactivated',
        now,
      );
      return toBranchSummary(updated);
    });
  }

  /**
   * The branch row and then the actor row (decision 0007). Branch first is what
   * makes same-branch contention wait on one row instead of holding the actor
   * while waiting for the branch.
   */
  private async lockBranchAndActor(
    identity: AuthenticatedSession,
    branchId: string,
  ): Promise<{ readonly actor: User; readonly branch: Branch }> {
    const branch = await this.deps.branches.lockInBusiness(branchId, identity.businessId);
    if (branch === undefined) {
      throw new BranchNotFoundError();
    }
    const actor = await this.lockActor(identity);
    return { actor, branch };
  }

  private async lockActor(identity: AuthenticatedSession): Promise<User> {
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

  /** The actor of a read: from the database, so a demotion or deactivation is seen. */
  private async requireActor(
    identity: AuthenticatedSession,
    permission: 'viewBranchList' | 'manageBranches',
  ): Promise<User> {
    const actor = await this.deps.users.findInBusiness(identity.userId, identity.businessId);
    if (
      actor === undefined ||
      !actor.isActive ||
      actor.id !== identity.userId ||
      actor.businessId !== identity.businessId
    ) {
      throw new UnauthenticatedError();
    }
    this.assertPermission(actor, permission);
    return actor;
  }

  private assertPermission(actor: User, permission: 'viewBranchList' | 'manageBranches'): void {
    if (!hasPermission(actor.role, permission)) {
      throw new ForbiddenError();
    }
  }

  /** The branch events of S38: actor, business and the branch they are about. */
  private async appendAudit(
    actor: User,
    branch: Branch,
    event: 'branch_created' | 'branch_updated' | 'branch_deactivated' | 'branch_reactivated',
    occurredAt: Date,
  ): Promise<void> {
    await this.deps.audit.append({
      businessId: actor.businessId,
      event,
      actorUserId: actor.id,
      targetBranchId: branch.id,
      username: actor.username,
      address: null,
      occurredAt,
    });
  }
}
