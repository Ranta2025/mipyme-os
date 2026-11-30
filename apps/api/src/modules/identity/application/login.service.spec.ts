import { describe, expect, it } from 'vitest';
import {
  FakeAuditRepository,
  FakeBusinessRepository,
  FakeClock,
  FakeIdentityStore,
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
  const passwordHasher = new FakePasswordHasher();
  const sessionRepository = new FakeSessionRepository(store);
  const service = new LoginService({
    unitOfWork,
    businesses: new FakeBusinessRepository(store),
    users,
    sessions: sessionRepository,
    audit,
    throttleAttempts,
    passwordHasher,
    tokens: new FakeSessionTokenProvider(),
    clock,
    sessionPolicy: SESSION_POLICY,
    throttle: { ...THROTTLE, maxFailures: options.limit ?? THROTTLE.maxFailures },
  });

  return { service, store, unitOfWork, audit, passwordHasher, users, clock, throttleAttempts };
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

    expect(unitOfWork.runs).toBe(1);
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

    expect(throttleAttempts.locks).toEqual([{ username: 'nadie', address: '10.0.0.5' }]);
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
    expect(store.audit).toHaveLength(THROTTLE.maxFailures);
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

  it('takes the throttle locks before locking the user row (S13)', async () => {
    const { service, users, throttleAttempts } = harness();
    const order: string[] = [];
    const lockThrottle = throttleAttempts.lock.bind(throttleAttempts);
    throttleAttempts.lock = async (key) => {
      order.push('throttle');
      await lockThrottle(key);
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
