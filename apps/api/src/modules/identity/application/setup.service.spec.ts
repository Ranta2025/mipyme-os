import type { SetupRequest } from '@mipyme-os/contracts';
import { describe, expect, it } from 'vitest';
import { SetupAlreadyCompletedError } from '../domain/identity-errors';
import { MAIN_BRANCH_NAME } from '../domain/branch';
import {
  FakeAuditRepository,
  FakeBranchRepository,
  FakeBusinessRepository,
  FakeClock,
  FakeIdentityStore,
  FakePasswordHasher,
  FakeSessionRepository,
  FakeSessionTokenProvider,
  FakeUnitOfWork,
  FakeUserRepository,
} from '../testing/identity-fakes.test-support';
import { SetupService } from './setup.service';

const NOW = new Date('2026-01-01T00:00:00.000Z');
const SESSION_POLICY = { absoluteTtlMs: 43_200_000, idleTtlMs: 1_800_000 };

const REQUEST: SetupRequest = {
  businessName: 'Bodega La Esquina',
  ownerFullName: 'Ana Pérez',
  username: 'ana',
  password: 'frase segura 123',
};

function harness() {
  const store = new FakeIdentityStore();
  const unitOfWork = new FakeUnitOfWork(store);
  const clock = new FakeClock(NOW);
  const businesses = new FakeBusinessRepository(store);
  const branches = new FakeBranchRepository(store);
  const users = new FakeUserRepository(store);
  const sessions = new FakeSessionRepository(store);
  const audit = new FakeAuditRepository(store);
  const passwordHasher = new FakePasswordHasher();
  const tokens = new FakeSessionTokenProvider();
  const service = new SetupService({
    unitOfWork,
    businesses,
    branches,
    users,
    sessions,
    audit,
    passwordHasher,
    tokens,
    clock,
    sessionPolicy: SESSION_POLICY,
  });

  return {
    service,
    store,
    unitOfWork,
    businesses,
    branches,
    users,
    sessions,
    audit,
    passwordHasher,
    tokens,
    clock,
  };
}

describe('SetupService (S2)', () => {
  it('reports that setup is required while no business exists', async () => {
    const { service, store } = harness();

    await expect(service.status()).resolves.toEqual({ setupRequired: true });

    store.businesses.push({ id: 'business-1', name: 'Bodega' });
    await expect(service.status()).resolves.toEqual({ setupRequired: false });
  });

  it('creates the business and the owner, signed in, in one unit of work', async () => {
    const { service, store, unitOfWork } = harness();

    const started = await service.setup(REQUEST);

    // Two units: the read that refuses a completed install before hashing, and
    // the one that writes the business, the owner and the session (S2, S25).
    expect(unitOfWork.runs).toBe(2);
    expect(unitOfWork.commits).toBe(2);
    expect(store.businesses).toHaveLength(1);
    expect(store.businesses[0]?.name).toBe('Bodega La Esquina');
    expect(store.users).toHaveLength(1);
    expect(store.users[0]).toMatchObject({
      businessId: store.businesses[0]?.id,
      fullName: 'Ana Pérez',
      username: 'ana',
      role: 'owner',
      isActive: true,
    });
    expect(store.sessions).toHaveLength(1);
    expect(store.sessions[0]).toMatchObject({
      businessId: store.businesses[0]?.id,
      userId: store.users[0]?.id,
      createdAt: NOW,
      lastUsedAt: NOW,
      revokedAt: null,
    });
    expect(store.audit).toHaveLength(1);
    expect(store.audit[0]).toEqual({
      event: 'setup',
      businessId: store.businesses[0]?.id,
      actorUserId: store.users[0]?.id,
      username: 'ana',
      address: null,
      occurredAt: NOW,
    });
    expect(started.session).toEqual({
      user: {
        id: store.users[0]?.id,
        fullName: 'Ana Pérez',
        username: 'ana',
        role: 'owner',
      },
      business: { id: store.businesses[0]?.id, name: 'Bodega La Esquina' },
    });
  });


  it('creates the main branch named Principal in the same unit as the business and the owner (S36)', async () => {
    const { service, store, unitOfWork } = harness();

    await service.setup(REQUEST);

    // One unit writes the business, its main branch, the owner and the session:
    // a business never exists without its "Principal".
    expect(unitOfWork.commits).toBe(2);
    expect(store.branches).toHaveLength(1);
    expect(store.branches[0]).toMatchObject({
      businessId: store.businesses[0]?.id,
      name: MAIN_BRANCH_NAME,
      address: null,
      phone: null,
      isActive: true,
      isMain: true,
    });
    // The setup record covers the branch, so no second branch event is written (S38).
    expect(store.audit.map((entry) => entry.event)).toEqual(['setup']);
  });

  it('stores only the hash of the session token and returns the token once (S4, S6)', async () => {
    const { service, store, tokens } = harness();

    const started = await service.setup(REQUEST);

    expect(started.token).toMatch(/^token-/);
    expect(tokens.hash(started.token)).toBe(store.sessions[0]?.tokenHash);
    expect(JSON.stringify(store.sessions[0])).not.toContain(started.token);
    const serialized = JSON.stringify(started.session);
    expect(serialized).not.toContain(REQUEST.password);
    expect(serialized).not.toContain('argon2id$');
    expect(serialized).not.toContain(started.token);
  });

  it('hashes the owner password once, for the setup that writes it', async () => {
    const { service, passwordHasher } = harness();

    await service.setup(REQUEST);

    expect(passwordHasher.hashed).toEqual([REQUEST.password]);
  });

  it('checks for an existing business before hashing the password (S25)', async () => {
    const { service, store, passwordHasher, unitOfWork } = harness();
    store.businesses.push({ id: 'business-1', name: 'Bodega' });

    await expect(service.setup(REQUEST)).rejects.toBeInstanceOf(SetupAlreadyCompletedError);

    // A completed install costs one read, not ~100 ms of argon2 on a password
    // nobody will store (S25).
    expect(passwordHasher.hashed).toEqual([]);
    expect(unitOfWork.rollbacks).toBe(0);
    expect(store.users).toHaveLength(0);
  });

  it('refuses a second setup and writes nothing (409 once a business exists)', async () => {
    const { service, store, passwordHasher } = harness();
    await service.setup(REQUEST);

    await expect(service.setup(REQUEST)).rejects.toBeInstanceOf(SetupAlreadyCompletedError);

    // The second request did not even reach the hasher (S25).
    expect(passwordHasher.hashed).toEqual([REQUEST.password]);
    expect(store.businesses).toHaveLength(1);
    expect(store.users).toHaveLength(1);
    expect(store.sessions).toHaveLength(1);
    expect(store.audit).toHaveLength(1);
  });

  it('maps a unique violation of the install constraint to the same refusal and rolls back', async () => {
    const { service, store, businesses, unitOfWork } = harness();
    // Two concurrent setups both see no business; the database lets one win and
    // the loser hits the unique constraint, which the adapter translates.
    businesses.failNextCreate = new SetupAlreadyCompletedError();

    await expect(service.setup(REQUEST)).rejects.toBeInstanceOf(SetupAlreadyCompletedError);

    expect(unitOfWork.rollbacks).toBe(1);
    expect(store.businesses).toHaveLength(0);
    expect(store.users).toHaveLength(0);
    expect(store.sessions).toHaveLength(0);
    expect(store.audit).toHaveLength(0);
  });
});
