import { describe, expect, it } from 'vitest';
import type { User } from '../domain/user';
import {
  BranchNameAlreadyTakenError,
  BranchNotFoundError,
  ForbiddenError,
  MainBranchUndeactivatableError,
  UnauthenticatedError,
} from '../domain/identity-errors';
import {
  FakeAuditRepository,
  FakeBranchRepository,
  FakeClock,
  FakeIdentityStore,
  FakeUnitOfWork,
  FakeUserRepository,
} from '../testing/identity-fakes.test-support';
import type { AuthenticatedSession } from './session.service';
import { BranchService } from './branch.service';

/**
 * The branch rules of S35, S37 and S38 at the use case level: permission,
 * single-business scoping, the main branch, the duplicate name, idempotence and
 * the audit row written with the change.
 *
 * The lock order of decision 0007 is pinned here too: the edit and the state
 * actions take the **branch row first and the actor row afterwards**, which is
 * what keeps two managers of the same branch waiting instead of closing a cycle.
 * The real row lock and the absence of a deadlock are proven over PostgreSQL by
 * the lock-order integration spec.
 */
const NOW = new Date('2026-01-01T00:00:00.000Z');
const BUSINESS = 'business-1';

function harness() {
  const store = new FakeIdentityStore();
  const calls: string[] = [];
  const unitOfWork = new FakeUnitOfWork(store);
  const clock = new FakeClock(NOW);
  const users = new FakeUserRepository(store, calls);
  const branches = new FakeBranchRepository(store, calls);
  const audit = new FakeAuditRepository(store);
  const service = new BranchService({ unitOfWork, branches, users, audit, clock });

  store.businesses.push({ id: BUSINESS, name: 'Bodega La Esquina' });
  pushUser(store, { role: 'owner' });

  return { service, store, calls, unitOfWork, users, branches, audit, clock };
}

/** Changes the signed-in user of a test without leaving an `undefined` behind. */
function replaceActor(store: FakeIdentityStore, overrides: Partial<User>): void {
  const actor = store.users[0];
  if (actor === undefined) {
    throw new Error('el arnés no sembró al usuario de la sesión');
  }
  store.users[0] = { ...actor, ...overrides };
}

function pushUser(store: FakeIdentityStore, overrides: Partial<User> = {}): User {
  const user: User = {
    id: 'user-owner',
    businessId: BUSINESS,
    fullName: 'Ana Pérez',
    username: 'ana',
    passwordHash: 'argon2id$hash',
    role: 'owner',
    isActive: true,
    ...overrides,
  };
  store.users.push(user);
  return user;
}

function ownerIdentity(overrides: Partial<AuthenticatedSession> = {}): AuthenticatedSession {
  return {
    sessionId: 'session-1',
    userId: 'user-owner',
    businessId: BUSINESS,
    role: 'owner',
    ...overrides,
  };
}

function pushBranch(
  store: FakeIdentityStore,
  overrides: Partial<{
    id: string;
    businessId: string;
    name: string;
    address: string | null;
    phone: string | null;
    isActive: boolean;
    isMain: boolean;
  }> = {},
): void {
  store.branches.push({
    id: 'branch-1',
    businessId: BUSINESS,
    name: 'Centro',
    address: null,
    phone: null,
    isActive: true,
    isMain: false,
    ...overrides,
  });
}

describe('BranchService.list (S37)', () => {
  it('lists only the branches of the session business, main first', async () => {
    const { service, store } = harness();
    pushBranch(store, { id: 'branch-z', name: 'Zona Sur' });
    pushBranch(store, { id: 'branch-main', name: 'Principal', isMain: true });
    pushBranch(store, { id: 'branch-other', businessId: 'business-2', name: 'Otra' });

    await expect(service.list(ownerIdentity())).resolves.toEqual([
      {
        id: 'branch-main',
        name: 'Principal',
        address: null,
        phone: null,
        isActive: true,
        isMain: true,
      },
      {
        id: 'branch-z',
        name: 'Zona Sur',
        address: null,
        phone: null,
        isActive: true,
        isMain: false,
      },
    ]);
  });

  it('refuses a role without viewBranchList and an inactive user (S12)', async () => {
    const { service, store } = harness();
    replaceActor(store, { role: 'cashier' });

    await expect(service.list(ownerIdentity())).rejects.toBeInstanceOf(ForbiddenError);

    replaceActor(store, { role: 'owner', isActive: false });
    await expect(service.list(ownerIdentity())).rejects.toBeInstanceOf(UnauthenticatedError);
  });
});

describe('BranchService.create (S35, S37, S38)', () => {
  it('stores the trimmed name and nulls for a blank address and phone, with its audit row', async () => {
    const { service, store, calls } = harness();

    const created = await service.create(ownerIdentity(), {
      name: '  Centro  ',
      address: '   ',
      phone: ' +54 11 5555-1234 ',
    });

    expect(created).toMatchObject({
      name: 'Centro',
      address: null,
      phone: '+54 11 5555-1234',
      isActive: true,
      isMain: false,
    });
    expect(store.branches).toHaveLength(1);
    expect(store.audit).toEqual([
      {
        businessId: BUSINESS,
        event: 'branch_created',
        actorUserId: 'user-owner',
        targetBranchId: created.id,
        username: 'ana',
        address: null,
        occurredAt: NOW,
      },
    ]);
    // Creation has no branch row to lock: only the actor row is taken.
    expect(calls).toEqual(['user:lock:user-owner']);
  });

  it('refuses a duplicate name ignoring case without writing anything (S35)', async () => {
    const { service, store } = harness();
    pushBranch(store, { name: 'Centro' });

    await expect(
      service.create(ownerIdentity(), { name: ' CENTRO ', address: null, phone: null }),
    ).rejects.toBeInstanceOf(BranchNameAlreadyTakenError);
    expect(store.branches).toHaveLength(1);
    expect(store.audit).toHaveLength(0);
  });

  it('refuses a manager role without manageBranches and writes nothing (S12, S37)', async () => {
    const { service, store } = harness();
    replaceActor(store, { role: 'cashier' });

    await expect(
      service.create(ownerIdentity(), { name: 'Centro', address: null, phone: null }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(store.branches).toHaveLength(0);
    expect(store.audit).toHaveLength(0);
  });
});

describe('BranchService.update (S35, S37, S38)', () => {
  it('locks the branch row before the actor row and audits the change', async () => {
    const { service, store, calls } = harness();
    pushBranch(store);

    const updated = await service.update(ownerIdentity(), 'branch-1', {
      name: ' Centro Nuevo ',
      address: ' Av. Siempre Viva 742 ',
      phone: '',
    });

    expect(updated).toMatchObject({
      id: 'branch-1',
      name: 'Centro Nuevo',
      address: 'Av. Siempre Viva 742',
      phone: null,
    });
    // Decision 0007: the branch row first, then the actor row.
    expect(calls).toEqual(['branch:lock:branch-1', 'user:lock:user-owner']);
    expect(store.audit).toEqual([
      {
        businessId: BUSINESS,
        event: 'branch_updated',
        actorUserId: 'user-owner',
        targetBranchId: 'branch-1',
        username: 'ana',
        address: null,
        occurredAt: NOW,
      },
    ]);
  });

  it('does not write an audit row when nothing changed', async () => {
    const { service, store } = harness();
    pushBranch(store, { address: 'Av. 1', phone: null });

    await service.update(ownerIdentity(), 'branch-1', {
      name: 'Centro',
      address: 'Av. 1',
      phone: null,
    });

    expect(store.audit).toHaveLength(0);
  });

  it('can rename the main branch, which stays main (S35)', async () => {
    const { service, store } = harness();
    pushBranch(store, { isMain: true, name: 'Principal' });

    const updated = await service.update(ownerIdentity(), 'branch-1', {
      name: 'Casa Central',
      address: null,
      phone: null,
    });

    expect(updated).toMatchObject({ name: 'Casa Central', isMain: true, isActive: true });
  });

  it('answers BranchNotFoundError for a branch of another business (S37)', async () => {
    const { service, store, calls } = harness();
    pushBranch(store, { id: 'branch-other', businessId: 'business-2' });

    await expect(
      service.update(ownerIdentity(), 'branch-other', {
        name: 'Otra',
        address: null,
        phone: null,
      }),
    ).rejects.toBeInstanceOf(BranchNotFoundError);
    // The actor row is not even taken: the branch was not there.
    expect(calls).toEqual(['branch:lock:branch-other']);
    expect(store.audit).toHaveLength(0);
  });
});

describe('BranchService state actions (S35, S38)', () => {
  it('never deactivates the main branch and keeps it active', async () => {
    const { service, store } = harness();
    pushBranch(store, { isMain: true, name: 'Principal' });

    await expect(service.deactivate(ownerIdentity(), 'branch-1')).rejects.toBeInstanceOf(
      MainBranchUndeactivatableError,
    );
    expect(store.branches[0]?.isActive).toBe(true);
    expect(store.audit).toHaveLength(0);
  });

  it('deactivates and reactivates a branch, keeping it listed, audited once per change', async () => {
    const { service, store } = harness();
    pushBranch(store);

    const off = await service.deactivate(ownerIdentity(), 'branch-1');
    expect(off.isActive).toBe(false);
    await expect(service.list(ownerIdentity())).resolves.toHaveLength(1);

    // Repeating the action succeeds without a second audit row (S35).
    await service.deactivate(ownerIdentity(), 'branch-1');
    expect(store.audit.map((entry) => entry.event)).toEqual(['branch_deactivated']);

    const on = await service.reactivate(ownerIdentity(), 'branch-1');
    expect(on.isActive).toBe(true);
    await service.reactivate(ownerIdentity(), 'branch-1');
    expect(store.audit.map((entry) => entry.event)).toEqual([
      'branch_deactivated',
      'branch_reactivated',
    ]);
    expect(store.audit.map((entry) => entry.targetBranchId)).toEqual(['branch-1', 'branch-1']);
  });

  it('follows the branch-then-actor lock order on the state actions too', async () => {
    const { service, store, calls } = harness();
    pushBranch(store);

    await service.deactivate(ownerIdentity(), 'branch-1');

    expect(calls).toEqual(['branch:lock:branch-1', 'user:lock:user-owner']);
  });
});
