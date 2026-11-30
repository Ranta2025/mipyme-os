import { describe, expect, it } from 'vitest';
import { UnauthenticatedError } from '../domain/identity-errors';
import { LogoutService } from './logout.service';
import { SessionService } from './session.service';
import {
  FakeAuditRepository,
  FakeBusinessRepository,
  FakeClock,
  FakeIdentityStore,
  FakeSessionRepository,
  FakeSessionTokenProvider,
  FakeUnitOfWork,
  FakeUserRepository,
} from '../testing/identity-fakes.test-support';

const NOW = new Date('2026-01-01T00:00:00.000Z');
const SESSION_POLICY = { absoluteTtlMs: 60_000, idleTtlMs: 10_000 };

function harness(options: { isActive?: boolean; withUser?: boolean } = {}) {
  const store = new FakeIdentityStore();
  store.businesses.push({ id: 'business-1', name: 'Bodega La Esquina' });
  if (options.withUser !== false) {
    store.users.push({
      id: 'user-1',
      businessId: 'business-1',
      fullName: 'Ana Pérez',
      username: 'Ana',
      passwordHash: 'argon2id$frase segura 123',
      role: 'owner',
      isActive: options.isActive ?? true,
    });
  }

  const unitOfWork = new FakeUnitOfWork(store);
  const clock = new FakeClock(NOW);
  const sessions = new FakeSessionRepository(store);
  const audit = new FakeAuditRepository(store);
  const tokens = new FakeSessionTokenProvider();
  const users = new FakeUserRepository(store);
  const sessionService = new SessionService({
    unitOfWork,
    users,
    businesses: new FakeBusinessRepository(store),
    sessions,
    tokens,
    clock,
    sessionPolicy: SESSION_POLICY,
  });
  const logoutService = new LogoutService({ unitOfWork, users, sessions, audit, clock });

  async function startSession(): Promise<{ token: string; sessionId: string }> {
    const token = tokens.create();
    const session = await sessions.create({
      businessId: 'business-1',
      userId: 'user-1',
      tokenHash: token.hash,
      createdAt: clock.now(),
      lastUsedAt: clock.now(),
    });
    return { token: token.value, sessionId: session.id };
  }

  return {
    store,
    users,
    sessions,
    audit,
    clock,
    sessionService,
    logoutService,
    startSession,
    unitOfWork,
  };
}

describe('SessionService (S4, S5)', () => {
  it('resolves a valid session and refreshes its last use', async () => {
    const { sessionService, startSession, store, clock } = harness();
    const { token, sessionId } = await startSession();
    clock.advance(5_000);

    await expect(sessionService.resolve(token)).resolves.toEqual({
      sessionId,
      businessId: 'business-1',
      userId: 'user-1',
      role: 'owner',
    });
    expect(store.sessions[0]?.lastUsedAt).toEqual(new Date(NOW.getTime() + 5_000));
  });

  it('refuses a token nobody issued, a revoked session and an expired one', async () => {
    const { sessionService, startSession, sessions, clock } = harness();
    const { token, sessionId } = await startSession();

    await expect(sessionService.resolve('token-inventado')).resolves.toBeUndefined();

    await sessions.revoke(sessionId, clock.now());
    await expect(sessionService.resolve(token)).resolves.toBeUndefined();

    const second = await startSession();
    clock.advance(SESSION_POLICY.idleTtlMs);
    await expect(sessionService.resolve(second.token)).resolves.toBeUndefined();

    const third = await startSession();
    clock.advance(SESSION_POLICY.absoluteTtlMs);
    await expect(sessionService.resolve(third.token)).resolves.toBeUndefined();
  });

  it('returns the signed-in user and its business for the session (GET /auth/session)', async () => {
    const { sessionService, startSession } = harness();
    const { token } = await startSession();
    const identity = await sessionService.resolve(token);

    await expect(sessionService.current(identity!)).resolves.toEqual({
      user: { id: 'user-1', fullName: 'Ana Pérez', username: 'Ana', role: 'owner' },
      business: { id: 'business-1', name: 'Bodega La Esquina' },
    });
  });

  it('refuses the session of a user that is gone or deactivated on every endpoint (S13)', async () => {
    const inactive = harness({ isActive: false });
    const inactiveSession = await inactive.startSession();
    await expect(inactive.sessionService.resolve(inactiveSession.token)).resolves.toBeUndefined();

    const gone = harness({ withUser: false });
    const goneSession = await gone.startSession();
    await expect(gone.sessionService.resolve(goneSession.token)).resolves.toBeUndefined();
  });

  it('refuses a session whose user belongs to another business (S33)', async () => {
    const { sessionService, startSession, store } = harness();
    const { token } = await startSession();

    // The row moved to another business without the session moving with it: the
    // session is no session any more, and nothing of that business is reachable
    // through it (S5).
    store.users = store.users.map((user) => ({ ...user, businessId: 'business-2' }));

    await expect(sessionService.resolve(token)).resolves.toBeUndefined();
  });

  it('reads the role from the row on every request, so a demotion applies at once (S33)', async () => {
    const { sessionService, startSession, store } = harness();
    const { token } = await startSession();

    const before = await sessionService.resolve(token);
    expect(before?.role).toBe('owner');

    store.users = store.users.map((user) => ({ ...user, role: 'cashier' as const }));

    // Never the role of the session when it started: a changed role is the one
    // the guard checks on the very next request (S12, S13).
    const after = await sessionService.resolve(token);
    expect(after?.role).toBe('cashier');
    expect(after?.userId).toBe('user-1');
  });

  it('refuses a session whose business disappeared', async () => {
    const { sessionService, startSession, store } = harness();
    const { token } = await startSession();
    store.businesses = [];
    const identity = await sessionService.resolve(token);

    await expect(sessionService.current(identity!)).rejects.toBeInstanceOf(UnauthenticatedError);
  });
});

describe('LogoutService (S4, S7)', () => {
  it('revokes the session and records the audit in the same unit', async () => {
    const { logoutService, sessionService, startSession, store, unitOfWork } = harness();
    const { token, sessionId } = await startSession();
    const identity = await sessionService.resolve(token);

    await logoutService.logout(identity!);

    expect(unitOfWork.runs).toBe(2);
    expect(store.sessions[0]?.revokedAt).toEqual(NOW);
    expect(store.audit).toEqual([
      {
        event: 'logout',
        businessId: 'business-1',
        actorUserId: 'user-1',
        username: null,
        address: null,
        occurredAt: NOW,
      },
    ]);
    await expect(sessionService.resolve(token)).resolves.toBeUndefined();
    expect(sessionId).toBe(store.sessions[0]?.id);
  });

  it('locks the identity_user row before the session row (S28, decision 0007)', async () => {
    const { logoutService, sessionService, startSession, users, sessions } = harness();
    const { token } = await startSession();
    const identity = await sessionService.resolve(token);
    const order: string[] = [];
    const lockRows = users.lockByIds.bind(users);
    users.lockByIds = async (ids) => {
      order.push(`user:${ids.join(',')}`);
      return await lockRows(ids);
    };
    const revoke = sessions.revoke.bind(sessions);
    sessions.revoke = async (id, at) => {
      order.push('session');
      return await revoke(id, at);
    };

    await logoutService.logout(identity!);

    // Holding the session and then waiting for the user row (the audit insert
    // takes a key share on it) is the cycle a concurrent revocation closes.
    expect(order).toEqual(['user:user-1', 'session']);
  });

  it('rolls the revocation back when the audit cannot be written', async () => {
    const { logoutService, sessionService, startSession, store, audit } = harness();
    const { token } = await startSession();
    const identity = await sessionService.resolve(token);
    audit.failNextAppend = new Error('la auditoría no responde');

    await expect(logoutService.logout(identity!)).rejects.toThrow('la auditoría no responde');

    expect(store.sessions[0]?.revokedAt).toBeNull();
    expect(store.audit).toHaveLength(0);
  });
});
