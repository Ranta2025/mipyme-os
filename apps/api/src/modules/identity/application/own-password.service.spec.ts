import { describe, expect, it } from 'vitest';
import {
  FakeAuditRepository,
  FakeClock,
  FakeIdentityStore,
  FakeLoginAdmission,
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
const SESSION_POLICY = { absoluteTtlMs: 43_200_000, idleTtlMs: 1_800_000 };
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
  const admissions = new FakeLoginAdmission();
  const passwordHasher = new FakePasswordHasher();
  const clock = new FakeClock(NOW);
  const service = new OwnPasswordService({
    unitOfWork,
    users,
    sessions,
    audit,
    throttleAttempts,
    admissions,
    passwordHasher,
    clock,
    sessionPolicy: SESSION_POLICY,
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

  // The session the guard resolved is live: the unit that writes re-reads it (S13).
  startSessions();

  return {
    service,
    store,
    unitOfWork,
    users,
    sessions,
    audit,
    throttleAttempts,
    admissions,
    passwordHasher,
    identity,
    startSessions,
    clock,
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

  it('verifies the current password and hashes the new one with no unit of work open (S23)', async () => {
    const { service, unitOfWork, passwordHasher, identity } = harness();
    const openDuringVerify: number[] = [];
    const openDuringHash: number[] = [];
    const verify = passwordHasher.verify.bind(passwordHasher);
    const hash = passwordHasher.hash.bind(passwordHasher);
    passwordHasher.verify = async (passwordHash, password) => {
      openDuringVerify.push(unitOfWork.open);
      return await verify(passwordHash, password);
    };
    passwordHasher.hash = async (password, options) => {
      openDuringHash.push(unitOfWork.open);
      return await hash(password, options);
    };

    await expect(
      service.change({
        identity,
        currentPassword: CURRENT,
        newPassword: NEXT,
        address: '10.0.0.5',
      }),
    ).resolves.toEqual({ kind: 'ok' });

    // Both argon2 calls happen with no transaction and no row lock held (S23).
    expect(openDuringVerify).toEqual([0]);
    expect(openDuringHash).toEqual([0]);
    expect(unitOfWork.open).toBe(0);
  });

  it('stores one attempt_throttled row per throttled attempt, with no verification (S24)', async () => {
    const { service, store, passwordHasher, identity } = harness();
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
    const verifications = passwordHasher.verified.length;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(
        service.change({
          identity,
          currentPassword: CURRENT,
          newPassword: NEXT,
          address: '10.0.0.5',
        }),
      ).resolves.toEqual({ kind: 'throttled' });
    }

    const throttled = store.audit.filter((entry) => entry.event === 'attempt_throttled');
    expect(throttled).toHaveLength(2);
    for (const entry of throttled) {
      expect(entry).toMatchObject({
        businessId: BUSINESS,
        actorUserId: 'u-ana',
        targetUserId: 'u-ana',
        username: 'ana',
        address: '10.0.0.5',
        occurredAt: NOW,
      });
    }
    expect(passwordHasher.verified).toHaveLength(verifications);
  });

  it('does not count attempt_throttled rows toward the limit (S24)', async () => {
    const { service, store, identity } = harness();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      store.audit.push({
        businessId: BUSINESS,
        event: 'attempt_throttled',
        actorUserId: 'u-ana',
        targetUserId: 'u-ana',
        username: 'ana',
        address: '10.0.0.5',
        occurredAt: NOW,
      });
    }

    await expect(
      service.change({
        identity,
        currentPassword: 'otra clave',
        newPassword: NEXT,
        address: '10.0.0.5',
      }),
    ).resolves.toEqual({ kind: 'wrong' });
  });

  it('answers 401 when the stored hash changed while the password was verified (S13)', async () => {
    const { service, users, store, identity } = harness();
    const lockRows = users.lockByIds.bind(users);
    // A manager reset commits before this change gets its row lock: the proof the
    // change verified is of a hash that is not the stored one any more.
    users.lockByIds = async (ids) => {
      await users.setPasswordHash({
        id: 'u-ana',
        businessId: BUSINESS,
        passwordHash: `argon2id$${'clave del gestor 789'}`,
      });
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

    // Nothing of the change survived: the row still holds the hash the reset
    // committed and no audit row of a change describes it.
    expect(store.users[0]?.passwordHash).toBe(`argon2id$${CURRENT}`);
    expect(store.audit.filter((entry) => entry.event === 'own_password_changed')).toHaveLength(0);
  });

  it('takes the throttle locks before locking its own row (S13, S14)', async () => {
    const { service, users, throttleAttempts, identity } = harness();
    const order: string[] = [];
    const lockThrottle = throttleAttempts.tryLock.bind(throttleAttempts);
    throttleAttempts.tryLock = async (key) => {
      order.push('throttle');
      return await lockThrottle(key);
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

  it('reserves an admission slot before verifying and releases it afterwards (S23)', async () => {
    const { service, admissions, passwordHasher, identity } = harness();
    const key = { username: 'ana', address: '10.0.0.5' };
    const reservedDuringVerify: number[] = [];
    const verify = passwordHasher.verify.bind(passwordHasher);
    passwordHasher.verify = async (passwordHash, password) => {
      reservedDuringVerify.push(admissions.inFlight(key));
      return await verify(passwordHash, password);
    };

    await expect(
      service.change({
        identity,
        currentPassword: CURRENT,
        newPassword: NEXT,
        address: '10.0.0.5',
      }),
    ).resolves.toEqual({ kind: 'ok' });

    expect(reservedDuringVerify).toEqual([1]);
    expect(admissions.reservations).toEqual([{ username: 'ana', address: '10.0.0.5', slots: 3 }]);
    expect(admissions.inFlight(key)).toBe(0);
  });

  it('answers 429 to a burst that already fills the budget, without a database lock (S23)', async () => {
    const { service, admissions, throttleAttempts, store, passwordHasher, identity } = harness();
    const key = { username: 'ana', address: '10.0.0.5' };
    for (let attempt = 0; attempt < THROTTLE.maxFailures; attempt += 1) {
      admissions.reserve(key, THROTTLE.maxFailures);
    }

    await expect(
      service.change({
        identity,
        currentPassword: CURRENT,
        newPassword: NEXT,
        address: '10.0.0.5',
      }),
    ).resolves.toEqual({ kind: 'throttled' });

    expect(throttleAttempts.locks).toEqual([]);
    expect(passwordHasher.verified).toEqual([]);
    expect(store.users[0]?.passwordHash).toBe(`argon2id$${CURRENT}`);
    expect(store.audit.map((entry) => entry.event)).toEqual(['attempt_throttled']);
  });

  it('releases the admission slot when the change fails (S23)', async () => {
    const { service, admissions, audit, identity } = harness();
    const key = { username: 'ana', address: '10.0.0.5' };
    audit.failNextAppend = new Error('la auditoría no responde');

    await expect(
      service.change({
        identity,
        currentPassword: CURRENT,
        newPassword: NEXT,
        address: '10.0.0.5',
      }),
    ).rejects.toThrow('la auditoría no responde');

    expect(admissions.inFlight(key)).toBe(0);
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

describe('OwnPasswordService under contention (S7, S22, S23, S24)', () => {
  it('answers throttled without counting or verifying when another attempt holds the throttle', async () => {
    const { service, throttleAttempts, store, passwordHasher, identity } = harness();
    let counts = 0;
    const count = throttleAttempts.countFailures.bind(throttleAttempts);
    throttleAttempts.countFailures = async (query) => {
      counts += 1;
      return await count(query);
    };
    throttleAttempts.contended = true;

    await expect(
      service.change({
        identity,
        currentPassword: CURRENT,
        newPassword: NEXT,
        address: '10.0.0.5',
      }),
    ).resolves.toEqual({ kind: 'throttled' });

    // S23: contention is a refusal, not a queue behind the attempt ahead.
    expect(counts).toBe(0);
    expect(passwordHasher.verified).toEqual([]);
    expect(store.users[0]?.passwordHash).toBe(`argon2id$${CURRENT}`);
    expect(store.audit.map((entry) => entry.event)).toEqual(['attempt_throttled']);
  });

  it('counts and audits the failed change even when the throttle is contended (S22)', async () => {
    const { service, throttleAttempts, store, passwordHasher, identity } = harness();
    const verify = passwordHasher.verify.bind(passwordHasher);
    passwordHasher.verify = async (passwordHash, password) => {
      const matches = await verify(passwordHash, password);
      throttleAttempts.contended = true;
      return matches;
    };

    // Same rule as the login: the row of a failure whose password was verified is
    // counted under the throttle, never written behind its back (S3, S22).
    await expect(
      service.change({
        identity,
        currentPassword: 'otra clave',
        newPassword: NEXT,
        address: '10.0.0.5',
      }),
    ).resolves.toEqual({ kind: 'wrong' });

    expect(store.audit.map((entry) => entry.event)).toEqual(['password_change_failed']);
    expect(store.users[0]?.passwordHash).toBe(`argon2id$${CURRENT}`);
    expect(throttleAttempts.claims).toHaveLength(1);
    expect(throttleAttempts.locks).toHaveLength(2);
  });

  it('refuses the rest of a burst from memory once the window reaches the limit (S23)', async () => {
    const { service, admissions, throttleAttempts, store, clock, identity } = harness();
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

    let counts = 0;
    let locks = 0;
    const count = throttleAttempts.countFailures.bind(throttleAttempts);
    throttleAttempts.countFailures = async (query) => {
      counts += 1;
      return await count(query);
    };
    const lock = throttleAttempts.tryLock.bind(throttleAttempts);
    throttleAttempts.tryLock = async (key) => {
      locks += 1;
      return await lock(key);
    };

    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(
        service.change({
          identity,
          currentPassword: CURRENT,
          newPassword: NEXT,
          address: '10.0.0.5',
        }),
      ).resolves.toEqual({ kind: 'throttled' });
    }

    expect({ counts, locks }).toEqual({ counts: 0, locks: 0 });
    expect(admissions.exhaustedWindows.at(-1)?.until).toEqual(
      new Date(NOW.getTime() + THROTTLE.windowMs),
    );

    // One instant after the window clears the change works again (S3, S14).
    clock.advance(THROTTLE.windowMs + 1);
    await expect(
      service.change({
        identity,
        currentPassword: CURRENT,
        newPassword: NEXT,
        address: '10.0.0.5',
      }),
    ).resolves.toEqual({ kind: 'ok' });
    expect(counts).toBe(1);
    expect(store.users[0]?.passwordHash).toBe(`argon2id$${NEXT}`);
  });

  it('refuses from memory only what the count of the database would also refuse (S3, S22)', async () => {
    const { service, store, identity, startSessions } = harness();
    startSessions();
    // Two failures of the own password from two addresses and one failed login of
    // another username from a third: neither bucket alone reaches the limit.
    store.audit.push(
      ...(
        [
          ['password_change_failed', 'ana', '10.0.0.1'],
          ['password_change_failed', 'ana', '10.0.0.2'],
          ['login_failed', 'beto', '10.0.0.3'],
        ] as const
      ).map(([event, username, address]) => ({
        businessId: BUSINESS,
        event,
        actorUserId: event === 'password_change_failed' ? 'u-ana' : null,
        username,
        address,
        occurredAt: NOW,
      })),
    );

    // The union of this attempt is the limit: two of `ana` plus this address.
    await expect(
      service.change({
        identity,
        currentPassword: CURRENT,
        newPassword: NEXT,
        address: '10.0.0.3',
      }),
    ).resolves.toEqual({ kind: 'throttled' });

    // From a clean address the same person counts its two failures, below the
    // limit: the memory of the process must not refuse the change.
    await expect(
      service.change({
        identity,
        currentPassword: CURRENT,
        newPassword: NEXT,
        address: '10.0.0.4',
      }),
    ).resolves.toEqual({ kind: 'ok' });
    expect(store.users[0]?.passwordHash).toBe(`argon2id$${NEXT}`);
  });

  it('answers throttled instead of 500 when the pool cannot lend a connection (S23)', async () => {
    const { service, unitOfWork, identity } = harness();
    unitOfWork.run = async () =>
      await Promise.reject(new Error('timeout exceeded when trying to connect'));

    await expect(
      service.change({
        identity,
        currentPassword: CURRENT,
        newPassword: NEXT,
        address: '10.0.0.5',
      }),
    ).resolves.toEqual({ kind: 'throttled' });
  });

  it('keeps the failure of a database that is down (S34)', async () => {
    const { service, unitOfWork, identity } = harness();
    unitOfWork.run = async () =>
      await Promise.reject(
        Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' }),
      );

    await expect(
      service.change({
        identity,
        currentPassword: CURRENT,
        newPassword: NEXT,
        address: '10.0.0.5',
      }),
    ).rejects.toThrow('connect ECONNREFUSED');
  });
});

/**
 * The session that ends while the new password hashes (S13, S23).
 *
 * Since S23 the hash runs with no unit of work open, so a logout, a role change,
 * a deactivation or a reset can revoke this very session while the request is in
 * argon2. The unit that stores the hash locks the actor's row first (decision
 * 0007) and re-reads its session: a session of a state that no longer exists
 * writes nothing and answers like any ended session.
 */
describe('OwnPasswordService: a session that ends while the password hashes (S13, S23)', () => {
  it('writes nothing when the session was revoked during the hash', async () => {
    const { service, store, identity, passwordHasher, sessions } = harness();

    const hash = passwordHasher.hash.bind(passwordHasher);
    passwordHasher.hash = async (password, options) => {
      // A logout or a revoking action of another request committed here.
      await sessions.revoke(identity.sessionId, NOW);
      return await hash(password, options);
    };

    await expect(
      service.change({
        identity,
        currentPassword: CURRENT,
        newPassword: NEXT,
        address: '10.0.0.5',
      }),
    ).rejects.toBeInstanceOf(UnauthenticatedError);

    // Nothing was stored: the password, the sessions and the trail are untouched.
    expect(store.users[0]?.passwordHash).toBe(`argon2id$${CURRENT}`);
    expect(store.sessions.find((session) => session.id === 's-other')?.revokedAt).toBeNull();
    expect(store.audit).toHaveLength(0);
  });

  it('writes nothing when the session expired during the hash', async () => {
    const { service, store, identity, passwordHasher, clock } = harness();

    const hash = passwordHasher.hash.bind(passwordHasher);
    passwordHasher.hash = async (password, options) => {
      clock.advance(SESSION_POLICY.idleTtlMs + 1);
      return await hash(password, options);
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
    expect(store.audit).toHaveLength(0);
  });

  it('changes the password of a live session (control)', async () => {
    const { service, store, identity } = harness();

    await expect(
      service.change({
        identity,
        currentPassword: CURRENT,
        newPassword: NEXT,
        address: '10.0.0.5',
      }),
    ).resolves.toEqual({ kind: 'ok' });
    expect(store.users[0]?.passwordHash).toBe(`argon2id$${NEXT}`);
  });
});
