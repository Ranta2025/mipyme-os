import type { UserSummary } from '@mipyme-os/contracts';
import { describe, expect, it } from 'vitest';
import {
  FakeAuditRepository,
  FakeClock,
  FakeIdentityStore,
  FakePasswordHasher,
  FakeSessionRepository,
  FakeUnitOfWork,
  FakeUserRepository,
} from '../testing/identity-fakes.test-support';
import type { User } from '../domain/user';
import {
  ForbiddenError,
  UnauthenticatedError,
  OwnPasswordViaManagerError,
  OwnerImmutableError,
  RoleNotAssignableError,
  SelfManagementError,
  UserNotFoundError,
  UsernameAlreadyTakenError,
} from '../domain/identity-errors';
import type { AuthenticatedSession } from './session.service';
import { UserManagementService } from './user-management.service';
import type { AuditEntry } from '../domain/audit';

const NOW = new Date('2026-01-01T00:00:00.000Z');
const BUSINESS = 'business-1';
const SESSION_POLICY = { absoluteTtlMs: 43_200_000, idleTtlMs: 1_800_000 };

function user(overrides: Partial<User> & Pick<User, 'id'>): User {
  return {
    businessId: BUSINESS,
    fullName: overrides.id,
    username: overrides.id,
    passwordHash: 'argon2id$clave vieja',
    role: 'cashier',
    isActive: true,
    ...overrides,
  };
}

const OWNER = user({ id: 'u-owner', fullName: 'Ana', username: 'ana', role: 'owner' });
const ADMIN = user({ id: 'u-admin', fullName: 'Beto', username: 'beto', role: 'admin' });
const CASHIER = user({ id: 'u-cashier', fullName: 'Carla', username: 'carla', role: 'cashier' });
const WAREHOUSE = user({
  id: 'u-warehouse',
  fullName: 'Willy',
  username: 'willy',
  role: 'warehouse',
});

function identityOf(actor: User, sessionId = `s-${actor.id}`): AuthenticatedSession {
  return {
    sessionId,
    userId: actor.id,
    businessId: actor.businessId,
    role: actor.role,
  };
}

function harness() {
  const store = new FakeIdentityStore();
  store.businesses.push({ id: BUSINESS, name: 'Bodega' }, { id: 'business-2', name: 'Otra' });
  store.users.push(
    OWNER,
    ADMIN,
    CASHIER,
    WAREHOUSE,
    user({
      id: 'u-other-owner',
      businessId: 'business-2',
      fullName: 'Otra',
      username: 'otra',
      role: 'owner',
    }),
  );

  const unitOfWork = new FakeUnitOfWork(store);
  const users = new FakeUserRepository(store);
  const sessions = new FakeSessionRepository(store);
  const audit = new FakeAuditRepository(store);
  const passwordHasher = new FakePasswordHasher();
  const clock = new FakeClock(NOW);
  const service = new UserManagementService({
    unitOfWork,
    users,
    sessions,
    audit,
    passwordHasher,
    clock,
    sessionPolicy: SESSION_POLICY,
  });

  /** A live session row of this actor, the one the guard resolved (S4, S13). */
  function seedSession(identity: AuthenticatedSession): void {
    if (store.sessions.some((session) => session.id === identity.sessionId)) {
      return;
    }
    store.sessions.push({
      id: identity.sessionId,
      businessId: identity.businessId,
      userId: identity.userId,
      tokenHash: `hash-${identity.sessionId}`,
      createdAt: NOW,
      lastUsedAt: NOW,
      revokedAt: null,
    });
  }

  function sessionOf(actor: User, sessionId?: string): AuthenticatedSession {
    const identity = identityOf(actor, sessionId);
    seedSession(identity);
    return identity;
  }

  async function startSession(actor: User, sessionId?: string): Promise<AuthenticatedSession> {
    const identity = identityOf(actor, sessionId);
    await sessions.create({
      businessId: actor.businessId,
      userId: actor.id,
      tokenHash: `hash-${identity.sessionId}`,
      createdAt: NOW,
      lastUsedAt: NOW,
    });
    return identity;
  }

  return {
    service,
    store,
    unitOfWork,
    users,
    sessions,
    audit,
    passwordHasher,
    clock,
    startSession,
    identityOf: sessionOf,
  };
}

function events(audit: readonly AuditEntry[]): readonly string[] {
  return audit.map((entry) => entry.event);
}

function summaryOf(id: string): UserSummary {
  const found = [OWNER, ADMIN, CASHIER, WAREHOUSE].find((candidate) => candidate.id === id);
  if (found === undefined) {
    throw new Error(`sin usuario ${id}`);
  }
  return {
    id: found.id,
    fullName: found.fullName,
    username: found.username,
    role: found.role,
    isActive: found.isActive,
  };
}

describe('UserManagementService: list (S10, S12, S20)', () => {
  it('lists every user of the business ordered by full name, without credentials', async () => {
    const { service, identityOf: identity } = harness();
    const owner = identity(OWNER);

    const users = await service.list(owner);

    expect(users.map((entry) => entry.fullName)).toEqual(['Ana', 'Beto', 'Carla', 'Willy']);
    expect(users.map((entry) => entry.id)).toEqual([
      'u-owner',
      'u-admin',
      'u-cashier',
      'u-warehouse',
    ]);
    expect(JSON.stringify(users)).not.toContain('argon2id');
    expect(users[0]).toEqual(summaryOf('u-owner'));
  });

  it('lets an admin see the list and refuses it to cashier and warehouse', async () => {
    const { service, identityOf: identity } = harness();

    await expect(service.list(identity(ADMIN))).resolves.toHaveLength(4);
    await expect(service.list(identity(CASHIER))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.list(identity(WAREHOUSE))).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('reads the role from the database, so a demoted manager loses the list at once (S12)', async () => {
    const { service, store, identityOf: identity } = harness();
    store.users = store.users.map((candidate) =>
      candidate.id === ADMIN.id ? { ...candidate, role: 'cashier' } : candidate,
    );

    await expect(service.list(identity(ADMIN))).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('UserManagementService: create (S10, S11, S15, S16, S21)', () => {
  it('creates a cashier with a hashed password and audits the target user only', async () => {
    const { service, store, passwordHasher, identityOf: identity } = harness();

    const created = await service.create(identity(OWNER), {
      fullName: ' Nuevo Empleado ',
      username: 'Nuevo',
      role: 'cashier',
      password: 'frase segura 123',
    });

    expect(created).toMatchObject({
      fullName: 'Nuevo Empleado',
      username: 'nuevo',
      role: 'cashier',
      isActive: true,
    });
    const stored = store.users.find((candidate) => candidate.id === created.id);
    expect(stored?.passwordHash).toBe('argon2id$frase segura 123');
    expect(passwordHasher.hashed).toEqual(['frase segura 123']);

    expect(store.audit).toEqual([
      expect.objectContaining({
        businessId: BUSINESS,
        event: 'user_created',
        actorUserId: OWNER.id,
        targetUserId: created.id,
        username: 'nuevo',
        occurredAt: NOW,
      }),
    ]);
    expect(store.audit[0]).not.toHaveProperty('oldRole');
    expect(store.audit[0]).not.toHaveProperty('newRole');
    expect(JSON.stringify(store.audit)).not.toContain('frase segura 123');
  });

  it('lets an admin create cashiers and warehouse users but no admin (S11)', async () => {
    const { service, identityOf: identity } = harness();

    await expect(
      service.create(identity(ADMIN), {
        fullName: 'Cajera',
        username: 'cajera',
        role: 'cashier',
        password: 'frase segura 123',
      }),
    ).resolves.toMatchObject({ role: 'cashier' });

    await expect(
      service.create(identity(ADMIN), {
        fullName: 'Otro admin',
        username: 'otro-admin',
        role: 'admin',
        password: 'frase segura 123',
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('refuses the owner role to every actor, setup is the only path (S11)', async () => {
    const { service, identityOf: identity } = harness();

    await expect(
      service.create(identity(OWNER), {
        fullName: 'Doble dueño',
        username: 'doble',
        role: 'owner',
        password: 'frase segura 123',
      }),
    ).rejects.toBeInstanceOf(RoleNotAssignableError);
  });

  it('hashes the initial password with no unit of work open (S23)', async () => {
    const { service, unitOfWork, passwordHasher, identityOf: identity } = harness();
    const openDuringHash: number[] = [];
    const hash = passwordHasher.hash.bind(passwordHasher);
    passwordHasher.hash = async (password, options) => {
      openDuringHash.push(unitOfWork.open);
      return await hash(password, options);
    };

    await service.create(identity(OWNER), {
      fullName: 'Cajera',
      username: 'cajera',
      role: 'cashier',
      password: 'frase segura 123',
    });

    // The permission check and the insert are one unit; argon2 is not inside it.
    expect(openDuringHash).toEqual([0]);
    expect(unitOfWork.open).toBe(0);
  });

  it('refuses a create without spending a hash (S10, S23)', async () => {
    const { service, passwordHasher, identityOf: identity } = harness();

    await expect(
      service.create(identity(ADMIN), {
        fullName: 'Otro admin',
        username: 'otro-admin',
        role: 'admin',
        password: 'frase segura 123',
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(passwordHasher.hashed).toEqual([]);
  });

  it('answers a taken username with 409 and writes nothing, ignoring case (S21)', async () => {
    const { service, store, identityOf: identity } = harness();
    const before = store.users.length;

    await expect(
      service.create(identity(OWNER), {
        fullName: 'Otra Carla',
        username: 'CARLA',
        role: 'cashier',
        password: 'frase segura 123',
      }),
    ).rejects.toBeInstanceOf(UsernameAlreadyTakenError);

    expect(store.users).toHaveLength(before);
    expect(store.audit).toHaveLength(0);
  });
});

describe('UserManagementService: edit name and role (S11, S13, S16, S19)', () => {
  it('changes the full name and the role, auditing both, and revokes the sessions (S13, S16)', async () => {
    const { service, store, sessions, identityOf: identity } = harness();
    await sessions.create({
      businessId: BUSINESS,
      userId: CASHIER.id,
      tokenHash: 'hash-cashier-1',
      createdAt: NOW,
      lastUsedAt: NOW,
    });

    const updated = await service.update(identity(OWNER), CASHIER.id, {
      fullName: 'Carla Nueva',
      role: 'warehouse',
    });

    expect(updated).toMatchObject({
      id: CASHIER.id,
      fullName: 'Carla Nueva',
      role: 'warehouse',
      isActive: true,
    });
    expect(store.users.find((candidate) => candidate.id === CASHIER.id)).toMatchObject({
      fullName: 'Carla Nueva',
      role: 'warehouse',
    });
    expect(store.audit.map((entry) => entry.event)).toEqual([
      'user_name_changed',
      'user_role_changed',
    ]);
    expect(store.audit[1]).toMatchObject({
      businessId: BUSINESS,
      actorUserId: OWNER.id,
      targetUserId: CASHIER.id,
      oldRole: 'cashier',
      newRole: 'warehouse',
      occurredAt: NOW,
    });
    expect(
      store.sessions.every(
        (session) => session.userId !== CASHIER.id || session.revokedAt !== null,
      ),
    ).toBe(true);
    expect(store.audit).toHaveLength(2);
  });

  it('audits only the field that changed', async () => {
    const { service, store, identityOf: identity } = harness();

    await service.update(identity(OWNER), CASHIER.id, { fullName: 'Carla Dos', role: 'cashier' });
    expect(events(store.audit)).toEqual(['user_name_changed']);

    store.audit.length = 0;
    await service.update(identity(OWNER), CASHIER.id, { fullName: 'Carla Dos', role: 'warehouse' });
    expect(events(store.audit)).toEqual(['user_role_changed']);
  });

  it('refuses the owner role to everyone and managing the owner itself (S11)', async () => {
    const { service, identityOf: identity } = harness();

    await expect(
      service.update(identity(OWNER), CASHIER.id, { fullName: 'Carla', role: 'owner' }),
    ).rejects.toBeInstanceOf(RoleNotAssignableError);

    await expect(
      service.update(identity(ADMIN), OWNER.id, { fullName: 'Ana', role: 'owner' }),
    ).rejects.toBeInstanceOf(OwnerImmutableError);
  });

  it('lets an admin move a user between cashier and warehouse but not touch an admin (S21)', async () => {
    const { service, identityOf: identity } = harness();

    await expect(
      service.update(identity(ADMIN), CASHIER.id, { fullName: 'Carla', role: 'warehouse' }),
    ).resolves.toMatchObject({ role: 'warehouse' });

    await expect(
      service.update(identity(ADMIN), CASHIER.id, { fullName: 'Carla', role: 'admin' }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    await expect(
      service.update(identity(ADMIN), ADMIN.id, { fullName: 'Beto', role: 'admin' }),
    ).rejects.toBeInstanceOf(SelfManagementError);
  });

  it('refuses the own role change and the own name of everyone but the owner (S11)', async () => {
    const { service, store, identityOf: identity } = harness();

    await expect(
      service.update(identity(OWNER), OWNER.id, { fullName: 'Ana', role: 'admin' }),
    ).rejects.toBeInstanceOf(SelfManagementError);

    await expect(
      service.update(identity(ADMIN), ADMIN.id, { fullName: 'Beto Dos', role: 'admin' }),
    ).rejects.toBeInstanceOf(SelfManagementError);

    await expect(
      service.update(identity(CASHIER), CASHIER.id, { fullName: 'Carla Dos', role: 'cashier' }),
    ).rejects.toBeInstanceOf(SelfManagementError);

    await expect(
      service.update(identity(OWNER), OWNER.id, { fullName: 'Ana Nueva', role: 'owner' }),
    ).resolves.toMatchObject({ fullName: 'Ana Nueva', role: 'owner' });
    expect(store.audit.map((entry) => entry.event)).toEqual(['user_name_changed']);
  });

  it('looks the target up inside the session business, so a foreign id is a 404 (S12)', async () => {
    const { service, identityOf: identity } = harness();

    await expect(
      service.update(identity(OWNER), 'u-other-owner', { fullName: 'Otra', role: 'admin' }),
    ).rejects.toBeInstanceOf(UserNotFoundError);
  });
});

describe('UserManagementService: deactivate and reactivate (S10, S11, S13, S16, S21)', () => {
  it('deactivates with the audit and the revocation in one unit, and repeats without a second audit', async () => {
    const { service, store, sessions, identityOf: identity } = harness();
    await sessions.create({
      businessId: BUSINESS,
      userId: WAREHOUSE.id,
      tokenHash: 'hash-warehouse-1',
      createdAt: NOW,
      lastUsedAt: NOW,
    });

    await service.deactivate(identity(OWNER), WAREHOUSE.id);
    expect(store.users.find((candidate) => candidate.id === WAREHOUSE.id)?.isActive).toBe(false);
    expect(store.audit.map((entry) => entry.event)).toEqual(['user_deactivated']);
    expect(store.sessions.find((session) => session.userId === WAREHOUSE.id)?.revokedAt).toEqual(
      NOW,
    );

    await service.deactivate(identity(OWNER), WAREHOUSE.id);
    expect(store.audit.map((entry) => entry.event)).toEqual(['user_deactivated']);
  });

  it('reactivates and repeats without a second audit', async () => {
    const { service, store, identityOf: identity } = harness();
    await service.deactivate(identity(OWNER), WAREHOUSE.id);
    store.audit.length = 0;

    await service.reactivate(identity(OWNER), WAREHOUSE.id);
    await service.reactivate(identity(OWNER), WAREHOUSE.id);

    expect(store.users.find((candidate) => candidate.id === WAREHOUSE.id)?.isActive).toBe(true);
    expect(store.audit.map((entry) => entry.event)).toEqual(['user_reactivated']);
  });

  it('refuses deactivating oneself and the owner (S11)', async () => {
    const { service, identityOf: identity } = harness();

    await expect(service.deactivate(identity(OWNER), OWNER.id)).rejects.toBeInstanceOf(
      SelfManagementError,
    );
    await expect(service.deactivate(identity(ADMIN), OWNER.id)).rejects.toBeInstanceOf(
      OwnerImmutableError,
    );
    await expect(service.deactivate(identity(ADMIN), ADMIN.id)).rejects.toBeInstanceOf(
      SelfManagementError,
    );
    await expect(service.deactivate(identity(ADMIN), WAREHOUSE.id)).resolves.toMatchObject({
      isActive: false,
    });
  });
});

describe('UserManagementService: reset password (S10, S11, S13, S15, S16, S21)', () => {
  it('sets the password a manager typed, revokes every session and audits the target', async () => {
    const { service, store, passwordHasher, sessions, identityOf: identity } = harness();
    await sessions.create({
      businessId: BUSINESS,
      userId: CASHIER.id,
      tokenHash: 'hash-cashier-1',
      createdAt: NOW,
      lastUsedAt: NOW,
    });

    await service.resetPassword(identity(OWNER), CASHIER.id, 'clave nueva 123');

    expect(passwordHasher.hashed).toEqual(['clave nueva 123']);
    expect(store.users.find((candidate) => candidate.id === CASHIER.id)?.passwordHash).toBe(
      'argon2id$clave nueva 123',
    );
    expect(store.sessions.find((session) => session.userId === CASHIER.id)?.revokedAt).toEqual(NOW);
    expect(store.audit).toEqual([
      expect.objectContaining({
        event: 'user_password_reset',
        actorUserId: OWNER.id,
        targetUserId: CASHIER.id,
      }),
    ]);
    expect(JSON.stringify(store.audit)).not.toContain('clave nueva 123');
  });

  it('refuses resetting the own password through the manager action (S21)', async () => {
    const { service, identityOf: identity } = harness();

    await expect(
      service.resetPassword(identity(OWNER), OWNER.id, 'clave nueva 123'),
    ).rejects.toBeInstanceOf(OwnPasswordViaManagerError);
    await expect(
      service.resetPassword(identity(ADMIN), ADMIN.id, 'clave nueva 123'),
    ).rejects.toBeInstanceOf(OwnPasswordViaManagerError);
  });

  it('hashes the reset password with no unit of work open (S23)', async () => {
    const { service, unitOfWork, passwordHasher, identityOf: identity } = harness();
    const openDuringHash: number[] = [];
    const hash = passwordHasher.hash.bind(passwordHasher);
    passwordHasher.hash = async (password, options) => {
      openDuringHash.push(unitOfWork.open);
      return await hash(password, options);
    };

    await service.resetPassword(identity(OWNER), CASHIER.id, 'clave nueva 123');

    // The actor and target rows are locked only by the unit that stores the hash
    // and revokes the sessions; argon2 runs before it (S23).
    expect(openDuringHash).toEqual([0]);
    expect(unitOfWork.open).toBe(0);
  });

  it('refuses a reset without spending a hash (S11, S21, S23)', async () => {
    const { service, passwordHasher, identityOf: identity } = harness();

    await expect(
      service.resetPassword(identity(ADMIN), OWNER.id, 'clave nueva 123'),
    ).rejects.toBeInstanceOf(OwnerImmutableError);
    await expect(
      service.resetPassword(identity(ADMIN), ADMIN.id, 'clave nueva 123'),
    ).rejects.toBeInstanceOf(OwnPasswordViaManagerError);
    expect(passwordHasher.hashed).toEqual([]);
  });

  it('refuses an admin resetting the owner or another admin (S11)', async () => {
    const { service, identityOf: identity } = harness();

    await expect(
      service.resetPassword(identity(ADMIN), OWNER.id, 'clave nueva 123'),
    ).rejects.toBeInstanceOf(OwnerImmutableError);
    await expect(
      service.resetPassword(identity(CASHIER), WAREHOUSE.id, 'clave nueva 123'),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});

/**
 * The manager session that ends while the password hashes (S13, S19, S23).
 *
 * A create and a reset hash outside every unit (S23), so the unit that stores the
 * hash locks the actor's row again and re-reads its session: a manager whose
 * session was revoked — by a deactivation and reactivation, a role change, a reset
 * or a logout while argon2 ran — writes nothing.
 */
describe('UserManagementService: a session that ends while the password hashes (S13, S19)', () => {
  it('refuses a create whose manager session was revoked during the hash', async () => {
    const { service, store, sessions, passwordHasher, startSession } = harness();
    const identity = await startSession(ADMIN);

    const hash = passwordHasher.hash.bind(passwordHasher);
    passwordHasher.hash = async (password, options) => {
      await sessions.revoke(identity.sessionId, NOW);
      return await hash(password, options);
    };

    await expect(
      service.create(identity, {
        fullName: 'Intruso',
        username: 'intruso',
        role: 'cashier',
        password: 'clave intrusa 123',
      }),
    ).rejects.toBeInstanceOf(UnauthenticatedError);

    expect(store.users.some((candidate) => candidate.username === 'intruso')).toBe(false);
    expect(store.audit).toHaveLength(0);
  });

  it('refuses a reset whose manager session was revoked during the hash', async () => {
    const { service, store, sessions, passwordHasher, startSession } = harness();
    const identity = await startSession(ADMIN);

    const hash = passwordHasher.hash.bind(passwordHasher);
    passwordHasher.hash = async (password, options) => {
      await sessions.revoke(identity.sessionId, NOW);
      return await hash(password, options);
    };

    await expect(
      service.resetPassword(identity, CASHIER.id, 'clave intrusa 123'),
    ).rejects.toBeInstanceOf(UnauthenticatedError);

    expect(store.users.find((candidate) => candidate.id === CASHIER.id)?.passwordHash).toBe(
      CASHIER.passwordHash,
    );
    expect(store.audit).toHaveLength(0);
  });
});
