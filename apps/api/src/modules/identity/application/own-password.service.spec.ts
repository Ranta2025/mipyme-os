import { describe, expect, it } from 'vitest';
import {
  FakeAuditRepository,
  FakeClock,
  FakeIdentityStore,
  FakeLoginThrottleRepository,
  FakePasswordHasher,
  FakeSessionRepository,
  FakeUnitOfWork,
  FakeUserRepository,
} from '../testing/identity-fakes.test-support';
import { UnauthenticatedError } from '../domain/identity-errors';
import type { AuthenticatedSession } from './session.service';
import { OwnPasswordService } from './own-password.service';

const NOW = new Date('2026-01-01T00:00:00.000Z');
const BUSINESS = 'business-1';
const THROTTLE = { maxFailures: 3, windowMs: 900_000 };
const CURRENT = 'frase segura 123';
const NEXT = 'frase nueva 456';

function harness(options: { isActive?: boolean } = {}) {
  const store = new FakeIdentityStore();
  store.businesses.push({ id: BUSINESS, name: 'Bodega' });
  store.users.push({
    id: 'u-ana',
    businessId: BUSINESS,
    fullName: 'Ana',
    username: 'Ana',
    passwordHash: `argon2id$${CURRENT}`,
    // A cashier, not the owner: the database keeps the owner active (S11), so a
    // deactivated owner is a state no request can produce.
    role: 'cashier',
    isActive: options.isActive ?? true,
  });

  const unitOfWork = new FakeUnitOfWork(store);
  const users = new FakeUserRepository(store);
  const sessions = new FakeSessionRepository(store);
  const audit = new FakeAuditRepository(store);
  const throttleAttempts = new FakeLoginThrottleRepository(store);
  const passwordHasher = new FakePasswordHasher();
  const clock = new FakeClock(NOW);
  const service = new OwnPasswordService({
    unitOfWork,
    users,
    sessions,
    audit,
    throttleAttempts,
    passwordHasher,
    clock,
    throttle: THROTTLE,
  });

  const identity: AuthenticatedSession = {
    sessionId: 's-current',
    userId: 'u-ana',
    businessId: BUSINESS,
    role: 'cashier',
  };

  function startSessions(): void {
    for (const sessionId of ['s-current', 's-other']) {
      store.sessions.push({
        id: sessionId,
        businessId: BUSINESS,
        userId: 'u-ana',
        tokenHash: `hash-${sessionId}`,
        createdAt: NOW,
        lastUsedAt: NOW,
        revokedAt: null,
      });
    }
  }

  return {
    service,
    store,
    unitOfWork,
    users,
    sessions,
    audit,
    throttleAttempts,
    identity,
    startSessions,
  };
}

describe('OwnPasswordService (S13, S14, S22)', () => {
  it('changes the own password, keeps the current session and revokes the others', async () => {
    const { service, store, sessions, identity, startSessions } = harness();
    startSessions();

    await expect(
      service.change({
        identity,
        currentPassword: CURRENT,
        newPassword: NEXT,
        address: '10.0.0.5',
      }),
    ).resolves.toEqual({ kind: 'ok' });

    expect(store.users[0]?.passwordHash).toBe(`argon2id$${NEXT}`);
    expect(store.sessions.find((session) => session.id === 's-current')?.revokedAt).toBeNull();
    expect(store.sessions.find((session) => session.id === 's-other')?.revokedAt).toEqual(NOW);
    expect(store.audit).toEqual([
      expect.objectContaining({
        event: 'own_password_changed',
        businessId: BUSINESS,
        actorUserId: 'u-ana',
        targetUserId: 'u-ana',
        username: 'ana',
        address: '10.0.0.5',
        occurredAt: NOW,
      }),
    ]);
    expect(JSON.stringify(store.audit)).not.toContain(NEXT);
    expect(sessions).toBeDefined();
  });

  it('changes nothing with a wrong current password and audits the failed change', async () => {
    const { service, store, identity, startSessions } = harness();
    startSessions();

    await expect(
      service.change({
        identity,
        currentPassword: 'otra clave',
        newPassword: NEXT,
        address: '10.0.0.5',
      }),
    ).resolves.toEqual({ kind: 'wrong' });

    expect(store.users[0]?.passwordHash).toBe(`argon2id$${CURRENT}`);
    expect(store.sessions.every((session) => session.revokedAt === null)).toBe(true);
    expect(store.audit).toEqual([
      expect.objectContaining({
        event: 'password_change_failed',
        actorUserId: 'u-ana',
        username: 'ana',
        address: '10.0.0.5',
      }),
    ]);
  });

  it('answers throttled after the limit, even with the right current password (S22)', async () => {
    const { service, store, identity } = harness();

    for (let attempt = 0; attempt < THROTTLE.maxFailures; attempt += 1) {
      await expect(
        service.change({
          identity,
          currentPassword: 'otra clave',
          newPassword: NEXT,
          address: '10.0.0.5',
        }),
      ).resolves.toEqual({ kind: 'wrong' });
    }

    await expect(
      service.change({
        identity,
        currentPassword: CURRENT,
        newPassword: NEXT,
        address: '10.0.0.5',
      }),
    ).resolves.toEqual({ kind: 'throttled' });

    expect(store.users[0]?.passwordHash).toBe(`argon2id$${CURRENT}`);
    expect(store.audit.filter((entry) => entry.event === 'own_password_changed')).toHaveLength(0);
  });

  it('shares the failed-login budget of the same username and address (S22)', async () => {
    const { service, store, identity } = harness();
    for (let attempt = 0; attempt < THROTTLE.maxFailures; attempt += 1) {
      store.audit.push({
        businessId: BUSINESS,
        event: 'login_failed',
        actorUserId: null,
        username: 'ana',
        address: '10.0.0.9',
        occurredAt: NOW,
      });
    }

    await expect(
      service.change({
        identity,
        currentPassword: CURRENT,
        newPassword: NEXT,
        address: '10.0.0.5',
      }),
    ).resolves.toEqual({ kind: 'throttled' });
  });

  it('takes the throttle locks before locking its own row (S13, S14)', async () => {
    const { service, users, throttleAttempts, identity } = harness();
    const order: string[] = [];
    const lockThrottle = throttleAttempts.lock.bind(throttleAttempts);
    throttleAttempts.lock = async (key) => {
      order.push('throttle');
      await lockThrottle(key);
    };
    const lockRows = users.lockByIds.bind(users);
    users.lockByIds = async (ids) => {
      order.push(`row:${ids.join(',')}`);
      return await lockRows(ids);
    };

    await expect(
      service.change({
        identity,
        currentPassword: CURRENT,
        newPassword: NEXT,
        address: '10.0.0.5',
      }),
    ).resolves.toEqual({ kind: 'ok' });

    // Same order as the login (decision 0007): holding the row and then waiting
    // for the throttle lock is what deadlocks with a login of the same user.
    expect(order).toEqual(['throttle', 'row:u-ana']);
  });

  it('answers 401 when the actor is deactivated while waiting for its row (S13)', async () => {
    const { service, store, users, identity } = harness();
    const lockRows = users.lockByIds.bind(users);
    users.lockByIds = async (ids) => {
      await users.setActive({ id: 'u-ana', businessId: BUSINESS, isActive: false });
      return await lockRows(ids);
    };

    await expect(
      service.change({
        identity,
        currentPassword: CURRENT,
        newPassword: NEXT,
        address: '10.0.0.5',
      }),
    ).rejects.toBeInstanceOf(UnauthenticatedError);

    expect(store.users[0]?.passwordHash).toBe(`argon2id$${CURRENT}`);
  });

  it('refuses an inactive or unknown session user before touching the password', async () => {
    const { service, store, identity } = harness({ isActive: false });

    await expect(
      service.change({
        identity,
        currentPassword: CURRENT,
        newPassword: NEXT,
        address: '10.0.0.5',
      }),
    ).rejects.toBeInstanceOf(UnauthenticatedError);
    expect(store.users[0]?.passwordHash).toBe(`argon2id$${CURRENT}`);
  });
});
