import { describe, expect, it } from 'vitest';
import type { User } from '../domain/user';
import { FakeIdentityStore, FakeUserRepository } from './identity-fakes.test-support';

/**
 * S11, S33: the in-memory users repository refuses what the database refuses.
 *
 * The fakes exist so the use cases can be tested without PostgreSQL; if they
 * allowed a state the server rejects with a constraint, a test would pass on a
 * business with two owners, or with an owner that is not active. These tests pin
 * the two rules of the migration to the fake:
 *
 * - `identity_user_single_owner_unique`: one `owner` per business,
 * - `identity_user_owner_active_check`: that owner is always active.
 */
function owner(overrides: Partial<User> = {}): User {
  return {
    id: 'u-owner',
    businessId: 'business-1',
    fullName: 'Ana Pérez',
    username: 'ana',
    passwordHash: 'argon2id$clave',
    role: 'owner',
    isActive: true,
    ...overrides,
  };
}

function harness(existing: readonly User[] = []): {
  store: FakeIdentityStore;
  users: FakeUserRepository;
} {
  const store = new FakeIdentityStore();
  store.users.push(...existing);
  return { store, users: new FakeUserRepository(store) };
}

const NEW_OWNER = {
  businessId: 'business-1',
  fullName: 'Otra Ana',
  username: 'otra',
  passwordHash: 'argon2id$clave',
  role: 'owner' as const,
  isActive: true,
};

describe('FakeUserRepository and the single owner (S11, S33)', () => {
  it('refuses a second owner of the same business, like the partial unique index', async () => {
    const { store, users } = harness([owner()]);

    await expect(users.create(NEW_OWNER)).rejects.toThrow('identity_user_single_owner_unique');

    expect(store.users).toHaveLength(1);
  });

  it('refuses an inactive owner, like the check constraint', async () => {
    const { store, users } = harness();

    await expect(users.create({ ...NEW_OWNER, isActive: false })).rejects.toThrow(
      'identity_user_owner_active_check',
    );

    expect(store.users).toHaveLength(0);
  });

  it('allows one owner per business', async () => {
    const { store, users } = harness([owner()]);

    await expect(users.create({ ...NEW_OWNER, businessId: 'business-2' })).resolves.toMatchObject({
      role: 'owner',
    });

    expect(store.users.map((user) => user.businessId)).toEqual(['business-1', 'business-2']);
  });

  it('refuses promoting a second user to owner and deactivating the owner', async () => {
    const cashier = owner({
      id: 'u-cashier',
      fullName: 'Carla',
      username: 'carla',
      role: 'cashier',
    });
    const { store, users } = harness([owner(), cashier]);

    await expect(
      users.updateNameAndRole({
        id: 'u-cashier',
        businessId: 'business-1',
        fullName: 'Carla',
        role: 'owner',
      }),
    ).rejects.toThrow('identity_user_single_owner_unique');
    await expect(
      users.setActive({ id: 'u-owner', businessId: 'business-1', isActive: false }),
    ).rejects.toThrow('identity_user_owner_active_check');

    expect(store.users.map((user) => [user.id, user.role, user.isActive])).toEqual([
      ['u-owner', 'owner', true],
      ['u-cashier', 'cashier', true],
    ]);
  });
});
