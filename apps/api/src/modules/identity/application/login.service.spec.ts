import { describe, expect, it } from 'vitest';
import {
  FakeAuditRepository,
  FakeBusinessRepository,
  FakeClock,
  FakeIdentityStore,
  FakeLoginAdmission,
  FakeLoginThrottleRepository,
  FakePasswordHasher,
  FakeSessionRepository,
  FakeSessionTokenProvider,
  FakeUnitOfWork,
  FakeUserRepository,
} from '../testing/identity-fakes.test-support';
import { DUMMY_PASSWORD_HASH } from '../domain/password';
import { LoginService } from './login.service';

const NOW = new Date('2026-01-01T00:00:00.000Z');
const SESSION_POLICY = { absoluteTtlMs: 43_200_000, idleTtlMs: 1_800_000 };
const THROTTLE = { maxFailures: 3, windowMs: 900_000 };
const PASSWORD = 'frase segura 123';

function harness(options: { limit?: number } = {}) {
  const store = new FakeIdentityStore();
  store.businesses.push({ id: 'business-1', name: 'Bodega La Esquina' });
  store.users.push({
    id: 'user-1',
    businessId: 'business-1',
    fullName: 'Ana Pérez',
    username: 'Ana',
    passwordHash: `argon2id$${PASSWORD}`,
    // A cashier, not the owner: the database keeps the owner active (S11), so
    // "an inactive user cannot sign in" can only be a non-owner (S3).
    role: 'cashier',
    isActive: true,
  });

  const unitOfWork = new FakeUnitOfWork(store);
  const clock = new FakeClock(NOW);
  const users = new FakeUserRepository(store);
  const audit = new FakeAuditRepository(store);
  const throttleAttempts = new FakeLoginThrottleRepository(store);
  const admissions = new FakeLoginAdmission();
  const passwordHasher = new FakePasswordHasher();
  const sessionRepository = new FakeSessionRepository(store);
  const service = new LoginService({
    unitOfWork,
    businesses: new FakeBusinessRepository(store),
    users,
    sessions: sessionRepository,
    audit,
    throttleAttempts,
    admissions,
    passwordHasher,
    tokens: new FakeSessionTokenProvider(),
    clock,
    sessionPolicy: SESSION_POLICY,
    throttle: { ...THROTTLE, maxFailures: options.limit ?? THROTTLE.maxFailures },
  });

  return {
    service,
    store,
    unitOfWork,
    audit,
    passwordHasher,
    users,
    clock,
    throttleAttempts,
    admissions,
  };
}

async function fail(service: LoginService, times: number, username = 'ana'): Promise<void> {
  for (let attempt = 0; attempt < times; attempt += 1) {
    const result = await service.login({ username, password: 'otra clave', address: '10.0.0.5' });
    expect(result.kind).toBe('invalid');
  }
}

describe('LoginService (S3)', () => {
  it('signs in with the right password and stores the session with the token hash only', async () => {
    const { service, store, unitOfWork } = harness();

    const result = await service.login({
      username: 'ana',
      password: PASSWORD,
      address: '10.0.0.5',
    });

    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') {
      return;
    }

    // At least one committed unit stores the session and its audit row; the
    // expensive work happens in units of its own (S23).
    expect(unitOfWork.commits).toBeGreaterThanOrEqual(1);
    expect(unitOfWork.open).toBe(0);
    expect(result.session).toEqual({
      user: { id: 'user-1', fullName: 'Ana Pérez', username: 'Ana', role: 'cashier' },
      business: { id: 'business-1', name: 'Bodega La Esquina' },
    });
    expect(store.sessions).toHaveLength(1);
    expect(store.sessions[0]?.tokenHash).not.toContain(result.token);
    expect(store.audit.map((entry) => entry.event)).toEqual(['login_succeeded']);
    expect(store.audit[0]).toMatchObject({
      businessId: 'business-1',
      actorUserId: 'user-1',
      username: 'ana',
      address: '10.0.0.5',
      occurredAt: NOW,
    });
  });

  it('matches the username ignoring its case', async () => {
    const { service } = harness();

    await expect(
      service.login({ username: 'ANA', password: PASSWORD, address: '10.0.0.5' }),
    ).resolves.toMatchObject({ kind: 'ok' });
    await expect(
      service.login({ username: '  ana ', password: PASSWORD, address: '10.0.0.5' }),
    ).resolves.toMatchObject({ kind: 'ok' });
  });

  it('answers a wrong user, a wrong password and an inactive user exactly the same', async () => {
    const { service, users, store, passwordHasher } = harness();

    const wrongUser = await service.login({
      username: 'nadie',
      password: PASSWORD,
      address: '10.0.0.5',
    });
    const wrongPassword = await service.login({
      username: 'ana',
      password: 'otra clave',
      address: '10.0.0.5',
    });
    await users.setActive({ id: 'user-1', businessId: 'business-1', isActive: false });
    const inactive = await service.login({
      username: 'ana',
      password: PASSWORD,
      address: '10.0.0.5',
    });

    expect(wrongUser).toEqual({ kind: 'invalid' });
    expect(wrongPassword).toEqual({ kind: 'invalid' });
    expect(inactive).toEqual({ kind: 'invalid' });
    // One verification each: an unknown user, a wrong password and an inactive
    // user cost exactly the same argon2 work (S3).
    expect(passwordHasher.verified).toHaveLength(3);
    expect(store.sessions).toHaveLength(0);
    expect(store.audit.map((entry) => entry.event)).toEqual([
      'login_failed',
      'login_failed',
      'login_failed',
    ]);
  });

  it('spends exactly one verification, against the dummy hash, when the username does not exist (S3)', async () => {
    const { service, passwordHasher } = harness();

    await service.login({ username: 'nadie', password: PASSWORD, address: '10.0.0.5' });

    expect(passwordHasher.verified).toEqual([DUMMY_PASSWORD_HASH]);
  });

  it('takes the throttle locks of the username and the address before counting (S3)', async () => {
    const { service, throttleAttempts } = harness();

    await service.login({ username: ' Nadie ', password: PASSWORD, address: '10.0.0.5' });

    // Every unit that decides an attempt takes them, with the normalized name
    // (the admission, and the outcome row of a failure).
    expect(throttleAttempts.locks.length).toBeGreaterThanOrEqual(1);
    expect(new Set(throttleAttempts.locks.map((key) => `${key.username}|${key.address}`))).toEqual(
      new Set(['nadie|10.0.0.5']),
    );
  });

  it('counts under the throttle locks in every unit that decides an attempt (S3)', async () => {
    const { service, throttleAttempts } = harness();
    const order: string[] = [];
    const claim = throttleAttempts.tryLock.bind(throttleAttempts);
    const lock = throttleAttempts.lock.bind(throttleAttempts);
    const count = throttleAttempts.countFailures.bind(throttleAttempts);
    throttleAttempts.tryLock = async (key) => {
      order.push('lock');
      return await claim(key);
    };
    throttleAttempts.lock = async (key) => {
      order.push('lock');
      await lock(key);
    };
    throttleAttempts.countFailures = async (query) => {
      order.push('count');
      return await count(query);
    };

    await service.login({ username: 'ana', password: 'otra clave', address: '10.0.0.5' });

    // Reserve, then record: the reservation claims the throttle without waiting,
    // the outcome row waits for it, and both count inside it.
    expect(order).toEqual(['lock', 'count', 'lock', 'count']);
  });

  it('audits the failure with the normalized username and no business when the user is unknown', async () => {
    const { service, store } = harness();

    await service.login({ username: ' Nadie ', password: PASSWORD, address: '10.0.0.5' });

    expect(store.audit[0]).toMatchObject({
      event: 'login_failed',
      businessId: null,
      actorUserId: null,
      username: 'nadie',
      address: '10.0.0.5',
    });
  });

  it('throttles repeated failures for one username, even with the right password', async () => {
    const { service, store } = harness();
    await fail(service, THROTTLE.maxFailures);

    const result = await service.login({
      username: 'ana',
      password: PASSWORD,
      address: '10.0.1.1',
    });

    expect(result).toEqual({ kind: 'throttled' });
    expect(store.sessions).toHaveLength(0);
    expect(store.audit.filter((entry) => entry.event === 'login_failed')).toHaveLength(
      THROTTLE.maxFailures,
    );
  });

  it('verifies the password with no unit of work open (S23)', async () => {
    const { service, unitOfWork, passwordHasher } = harness();
    const openDuringVerify: number[] = [];
    const verify = passwordHasher.verify.bind(passwordHasher);
    passwordHasher.verify = async (passwordHash, password) => {
      openDuringVerify.push(unitOfWork.open);
      return await verify(passwordHash, password);
    };

    await service.login({ username: 'ana', password: 'otra clave', address: '10.0.0.5' });
    await service.login({ username: 'nadie', password: 'otra clave', address: '10.0.0.6' });
    await service.login({ username: 'ana', password: PASSWORD, address: '10.0.0.7' });

    // A transaction held across argon2 keeps a pooled connection and its locks
    // for ~100 ms per attempt (S23).
    expect(openDuringVerify).toEqual([0, 0, 0]);
    expect(unitOfWork.open).toBe(0);
  });

  it('refuses from memory only what the count of the database would also refuse (S3, S23)', async () => {
    const { service, store } = harness();
    // Two failures of other usernames and one of `ana`, all from one address: the
    // address reaches the limit and the username of the next attempt does not.
    for (const username of ['uno', 'dos']) {
      store.audit.push({
        businessId: 'business-1',
        event: 'login_failed',
        actorUserId: null,
        username,
        address: '10.0.0.5',
        occurredAt: NOW,
      });
    }
    store.audit.push({
      businessId: 'business-1',
      event: 'login_failed',
      actorUserId: null,
      username: 'ana',
      address: '10.0.0.5',
      occurredAt: NOW,
    });

    // The fifth attempt of the address: the union reaches the limit.
    await expect(
      service.login({ username: 'ana', password: PASSWORD, address: '10.0.0.5' }),
    ).resolves.toEqual({ kind: 'throttled' });

    // The next attempt counts one failure for `ana` and none for its address, so
    // the database would let it in: the memory of the process must not refuse it.
    await expect(
      service.login({ username: 'ana', password: PASSWORD, address: '10.0.0.6' }),
    ).resolves.toMatchObject({ kind: 'ok' });
    expect(store.sessions).toHaveLength(1);
  });

  it('remembers nothing wider than the exact username and address when only the union reaches the limit (S3, S23)', async () => {
    const { service, store } = harness();
    // `ana` holds two failures from two addresses and `beto` one from a third:
    // neither bucket of the attempt that follows reaches the limit on its own.
    for (const [username, address] of [
      ['ana', '10.0.0.1'],
      ['ana', '10.0.0.2'],
      ['beto', '10.0.0.3'],
    ] as const) {
      store.audit.push({
        businessId: 'business-1',
        event: 'login_failed',
        actorUserId: null,
        username,
        address,
        occurredAt: NOW,
      });
    }

    // The union of this attempt is the limit (two of `ana` plus this address).
    await expect(
      service.login({ username: 'ana', password: PASSWORD, address: '10.0.0.3' }),
    ).resolves.toEqual({ kind: 'throttled' });

    // `ana` from a clean address counts its two failures: below the limit, so the
    // way in stays open for this username and this new address.
    await expect(
      service.login({ username: 'ana', password: PASSWORD, address: '10.0.0.4' }),
    ).resolves.toMatchObject({ kind: 'ok' });
    expect(store.sessions).toHaveLength(1);
  });

  it('stores one attempt_throttled row per throttled attempt, with no verification (S24)', async () => {
    const { service, store, clock, passwordHasher } = harness();
    await fail(service, THROTTLE.maxFailures);
    const verifications = passwordHasher.verified.length;

    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(
        service.login({ username: 'ana', password: PASSWORD, address: '10.0.0.5' }),
      ).resolves.toEqual({ kind: 'throttled' });
    }

    const throttled = store.audit.filter((entry) => entry.event === 'attempt_throttled');
    expect(throttled).toHaveLength(3);
    for (const entry of throttled) {
      expect(entry).toMatchObject({
        businessId: 'business-1',
        actorUserId: null,
        username: 'ana',
        address: '10.0.0.5',
        occurredAt: NOW,
      });
    }
    // A refused attempt is answered quickly: no argon2 work at all (S23).
    expect(passwordHasher.verified).toHaveLength(verifications);
    // Never counted toward the limit it just reached (S24): once the failures
    // leave the window the way in is open again.
    clock.advance(THROTTLE.windowMs + 1);
    await expect(
      service.login({ username: 'ana', password: PASSWORD, address: '10.0.0.5' }),
    ).resolves.toMatchObject({ kind: 'ok' });
  });

  it('stores a throttled attempt of an unknown username without a business (S24)', async () => {
    const { service, store } = harness();
    await fail(service, THROTTLE.maxFailures, 'nadie');

    await expect(
      service.login({ username: ' Nadie ', password: PASSWORD, address: '10.0.0.5' }),
    ).resolves.toEqual({ kind: 'throttled' });

    expect(store.audit.at(-1)).toMatchObject({
      event: 'attempt_throttled',
      businessId: null,
      actorUserId: null,
      username: 'nadie',
      address: '10.0.0.5',
    });
  });

  it('does not count attempt_throttled rows toward the limit (S24)', async () => {
    const { service, store } = harness();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      store.audit.push({
        businessId: 'business-1',
        event: 'attempt_throttled',
        actorUserId: null,
        username: 'ana',
        address: '10.0.0.5',
        occurredAt: NOW,
      });
    }

    await expect(
      service.login({ username: 'ana', password: 'otra clave', address: '10.0.0.5' }),
    ).resolves.toEqual({ kind: 'invalid' });
  });

  it('throttles repeated failures from one address across different usernames', async () => {
    const { service, store } = harness();
    await fail(service, THROTTLE.maxFailures, 'nadie');

    const result = await service.login({
      username: 'ana',
      password: PASSWORD,
      address: '10.0.0.5',
    });

    expect(result).toEqual({ kind: 'throttled' });
    expect(store.sessions).toHaveLength(0);
  });

  it('forgets failures that fell out of the window', async () => {
    const { service, clock, store } = harness();
    await fail(service, THROTTLE.maxFailures);

    clock.advance(THROTTLE.windowMs + 1);

    await expect(
      service.login({ username: 'ana', password: PASSWORD, address: '10.0.0.5' }),
    ).resolves.toMatchObject({ kind: 'ok' });
    expect(store.sessions).toHaveLength(1);
  });

  it('reserves an admission slot before verifying and releases it afterwards (S23)', async () => {
    const { service, admissions, passwordHasher } = harness();
    const key = { username: 'ana', address: '10.0.0.5' };
    const reservedDuringVerify: number[] = [];
    const verify = passwordHasher.verify.bind(passwordHasher);
    passwordHasher.verify = async (passwordHash, password) => {
      reservedDuringVerify.push(admissions.inFlight(key));
      return await verify(passwordHash, password);
    };

    await expect(
      service.login({ username: 'Ana', password: PASSWORD, address: '10.0.0.5' }),
    ).resolves.toMatchObject({ kind: 'ok' });

    // The slot covers the whole verification and the budget is what the window
    // leaves; it is free again once the attempt finished.
    expect(reservedDuringVerify).toEqual([1]);
    expect(admissions.reservations).toEqual([{ username: 'ana', address: '10.0.0.5', slots: 3 }]);
    expect(admissions.inFlight(key)).toBe(0);
  });

  it('answers 429 to a burst that already fills the budget, without a database lock (S23)', async () => {
    const { service, admissions, throttleAttempts, store, passwordHasher } = harness();
    const key = { username: 'ana', address: '10.0.0.5' };
    for (let attempt = 0; attempt < THROTTLE.maxFailures; attempt += 1) {
      admissions.reserve(key, THROTTLE.maxFailures);
    }

    await expect(
      service.login({ username: 'ana', password: PASSWORD, address: '10.0.0.5' }),
    ).resolves.toEqual({ kind: 'throttled' });

    // No waiting for the advisory locks and no argon2: the answer is quick and
    // the connection stays free for the rest of the install (S23).
    expect(throttleAttempts.locks).toEqual([]);
    expect(passwordHasher.verified).toEqual([]);
    expect(store.sessions).toHaveLength(0);
    expect(store.audit.map((entry) => entry.event)).toEqual(['attempt_throttled']);
    expect(store.audit[0]).toMatchObject({ businessId: 'business-1', username: 'ana' });
  });

  it('releases the admission slot when the attempt fails (S23)', async () => {
    const { service, admissions, audit } = harness();
    const key = { username: 'ana', address: '10.0.0.5' };
    audit.failNextAppend = new Error('la auditoría no responde');

    await expect(
      service.login({ username: 'ana', password: PASSWORD, address: '10.0.0.5' }),
    ).rejects.toThrow('la auditoría no responde');

    // A leaked slot would lock the username out of its own budget.
    expect(admissions.inFlight(key)).toBe(0);
  });

  it('takes the throttle locks before locking the user row (S13)', async () => {
    const { service, users, throttleAttempts } = harness();
    const order: string[] = [];
    const lockThrottle = throttleAttempts.tryLock.bind(throttleAttempts);
    throttleAttempts.tryLock = async (key) => {
      order.push('throttle');
      return await lockThrottle(key);
    };
    const lockRow = users.lockById.bind(users);
    users.lockById = async (id) => {
      order.push(`row:${id}`);
      return await lockRow(id);
    };

    await expect(
      service.login({ username: 'ana', password: PASSWORD, address: '10.0.0.5' }),
    ).resolves.toMatchObject({ kind: 'ok' });

    // One order for every path that touches both locks (decision 0007): the
    // throttle first, the user row afterwards. The reverse order is the deadlock
    // with the own password change (S13, S14).
    expect(order).toEqual(['throttle', 'row:user-1']);
  });

  it('stores no session when a password reset commits while the password is verified (S13)', async () => {
    const { service, store, users } = harness();
    const lockRow = users.lockById.bind(users);
    // The reset commits before this login gets its row lock, exactly like the
    // other transaction winning the race in PostgreSQL.
    users.lockById = async (id) => {
      await users.setPasswordHash({
        id,
        businessId: 'business-1',
        passwordHash: `argon2id$${'clave nueva 456'}`,
      });
      return await lockRow(id);
    };

    await expect(
      service.login({ username: 'ana', password: PASSWORD, address: '10.0.0.5' }),
    ).resolves.toEqual({ kind: 'invalid' });

    expect(store.sessions).toHaveLength(0);
    expect(store.audit.map((entry) => entry.event)).toEqual(['login_failed']);
  });

  it('stores no session when a deactivation commits while the password is verified (S13)', async () => {
    const { service, store, users } = harness();
    const lockRow = users.lockById.bind(users);
    users.lockById = async (id) => {
      await users.setActive({ id, businessId: 'business-1', isActive: false });
      return await lockRow(id);
    };

    await expect(
      service.login({ username: 'ana', password: PASSWORD, address: '10.0.0.5' }),
    ).resolves.toEqual({ kind: 'invalid' });

    expect(store.sessions).toHaveLength(0);
    expect(store.audit.map((entry) => entry.event)).toEqual(['login_failed']);
  });

  it('writes the failed login audit and the session in the same unit, rolling both back (S7)', async () => {
    const { service, store, audit } = harness();
    audit.failNextAppend = new Error('la auditoría no responde');

    await expect(
      service.login({ username: 'ana', password: PASSWORD, address: '10.0.0.5' }),
    ).rejects.toThrow('la auditoría no responde');

    expect(store.sessions).toHaveLength(0);
    expect(store.audit).toHaveLength(0);
  });
});

describe('LoginService when the database is the bottleneck (S23, S34)', () => {
  /**
   * What `pg-pool` throws when a burst keeps every connection of the process
   * busy for the whole checkout timeout: it is the pool refusing to lend a
   * connection, not the server being down (S23).
   */
  function poolCheckoutTimeout(): Error {
    return new Error('timeout exceeded when trying to connect');
  }

  /** What a database that is not there answers: nothing to do with a burst (S34). */
  function databaseDown(): Error {
    return Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), {
      code: 'ECONNREFUSED',
    });
  }

  it('answers throttled instead of 500 when the pool cannot lend a connection', async () => {
    const { service, unitOfWork } = harness();
    unitOfWork.run = async () => await Promise.reject(poolCheckoutTimeout());

    // A refusal is an answer of the throttle (429), never a 500 caused by the
    // shape of a burst (S23).
    await expect(
      service.login({ username: 'ana', password: PASSWORD, address: '10.0.0.5' }),
    ).resolves.toEqual({ kind: 'throttled' });
  });

  it('keeps the failure of a database that is down (S34)', async () => {
    const { service, unitOfWork } = harness();
    unitOfWork.run = async () => await Promise.reject(databaseDown());

    // S34: degraded behaviour is an error envelope without driver text, so the
    // refusal classification must not swallow a database that is not there.
    await expect(
      service.login({ username: 'ana', password: PASSWORD, address: '10.0.0.5' }),
    ).rejects.toThrow('connect ECONNREFUSED');
  });
});

describe('LoginService under contention (S3, S7, S23, S24)', () => {
  it('answers throttled without counting or verifying when another attempt holds the throttle', async () => {
    const { service, throttleAttempts, store, passwordHasher } = harness();
    let counts = 0;
    const count = throttleAttempts.countFailures.bind(throttleAttempts);
    throttleAttempts.countFailures = async (query) => {
      counts += 1;
      return await count(query);
    };
    throttleAttempts.contended = true;

    await expect(
      service.login({ username: 'ana', password: PASSWORD, address: '10.0.0.5' }),
    ).resolves.toEqual({ kind: 'throttled' });

    // S23: contention is a refusal, not a queue. The panic lock is tried, the
    // count is not even read and no password is verified.
    expect(throttleAttempts.locks).toHaveLength(1);
    expect(counts).toBe(0);
    expect(passwordHasher.verified).toEqual([]);
    expect(store.sessions).toHaveLength(0);
    expect(store.audit.map((entry) => entry.event)).toEqual(['attempt_throttled']);
    expect(store.audit[0]).toMatchObject({ businessId: 'business-1', username: 'ana' });
  });

  it('counts and audits a verified wrong password even when the throttle is contended (S3, S7)', async () => {
    const { service, throttleAttempts, store, passwordHasher } = harness();
    // The throttle is taken by somebody else while this attempt verifies: the
    // reservation already happened, and the outcome row must still be counted.
    const verify = passwordHasher.verify.bind(passwordHasher);
    passwordHasher.verify = async (passwordHash, password) => {
      const matches = await verify(passwordHash, password);
      throttleAttempts.contended = true;
      return matches;
    };

    // A failure row written without the locks could be missed by a reservation
    // counting at the same time, which would let the window verify one password
    // more than the limit; so the outcome waits for the throttle instead (S3).
    await expect(
      service.login({ username: 'ana', password: 'otra clave', address: '10.0.0.5' }),
    ).resolves.toEqual({ kind: 'invalid' });

    expect(store.audit.map((entry) => entry.event)).toEqual(['login_failed']);
    expect(store.audit[0]).toMatchObject({ businessId: 'business-1', username: 'ana' });
    // The claim and the outcome: two throttle takes, in that order.
    expect(throttleAttempts.claims).toHaveLength(1);
    expect(throttleAttempts.locks).toHaveLength(2);
    expect(store.sessions).toHaveLength(0);
  });

  it('refuses the rest of a burst from memory once the window reaches the limit (S23)', async () => {
    const { service, admissions, throttleAttempts, store, clock, passwordHasher } = harness();
    await fail(service, THROTTLE.maxFailures);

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
    const verifications = passwordHasher.verified.length;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(
        service.login({ username: 'ana', password: PASSWORD, address: '10.0.0.5' }),
      ).resolves.toEqual({ kind: 'throttled' });
    }

    // The window was marked exhausted by the failure that reached the limit, so
    // not one of the follow-up attempts asks the database again (S23).
    expect({ counts, locks }).toEqual({ counts: 0, locks: 0 });
    expect(passwordHasher.verified).toHaveLength(verifications);
    expect(store.audit.filter((entry) => entry.event === 'attempt_throttled')).toHaveLength(5);
    // The mark knows exactly when the window clears.
    expect(admissions.exhaustedWindows.at(-1)?.until).toEqual(
      new Date(NOW.getTime() + THROTTLE.windowMs),
    );

    // One instant after it, the way in is open again and the database decides.
    clock.advance(THROTTLE.windowMs + 1);
    await expect(
      service.login({ username: 'ana', password: PASSWORD, address: '10.0.0.5' }),
    ).resolves.toMatchObject({ kind: 'ok' });
    expect(counts).toBe(1);
    expect(store.sessions).toHaveLength(1);
  });

  it('marks the window and refuses without counting when the stored count is already at the limit (S23)', async () => {
    const { service, admissions, throttleAttempts, store, clock } = harness();
    for (let attempt = 0; attempt < THROTTLE.maxFailures; attempt += 1) {
      store.audit.push({
        businessId: 'business-1',
        event: 'login_failed',
        actorUserId: null,
        username: 'ana',
        address: '10.0.0.5',
        occurredAt: NOW,
      });
    }

    await expect(
      service.login({ username: 'ana', password: PASSWORD, address: '10.0.0.5' }),
    ).resolves.toEqual({ kind: 'throttled' });
    // Both buckets reached the limit on their own: each one is marked (S3, S23).
    expect(admissions.exhaustedWindows.map((window) => window.bucket.kind)).toEqual([
      'username',
      'address',
    ]);
    expect(store.audit.at(-1)).toMatchObject({ event: 'attempt_throttled' });

    // The next attempt is refused from memory: no lock, no count.
    const locks = throttleAttempts.locks.length;
    await expect(
      service.login({ username: 'ana', password: PASSWORD, address: '10.0.0.5' }),
    ).resolves.toEqual({ kind: 'throttled' });
    expect(throttleAttempts.locks).toHaveLength(locks);
    expect(store.audit.filter((entry) => entry.event === 'attempt_throttled')).toHaveLength(2);

    // The window clears at the oldest failure plus the window, and then the
    // database is asked again (S3).
    clock.advance(THROTTLE.windowMs + 1);
    expect(
      admissions.isWindowExhausted({ username: 'ana', address: '10.0.0.5' }, clock.now()),
    ).toBe(false);
  });
});
