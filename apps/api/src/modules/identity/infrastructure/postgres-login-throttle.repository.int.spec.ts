import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import {
  startIntegrationDatabase,
  type IntegrationDatabase,
} from '../../../platform/testing/integration-database.test-support';
import { PostgresAuditRepository } from './postgres-audit.repository';
import { PostgresLoginThrottleRepository } from './postgres-login-throttle.repository';

/**
 * The throttle against PostgreSQL (S3, S22, S23, S24).
 *
 * The use case tests prove the rule with fakes; these prove what only the server
 * can: which events the count reads, when the oldest failure of the window
 * happened (S23 refuses from memory until then), and that the claim of an attempt
 * is granted to one connection only and **refused, never queued**, while another
 * one holds it.
 */
const KEY = { username: 'ana', address: '10.0.0.5' };
const NOW = new Date('2026-01-01T00:00:00Z');
const WINDOW = { ...KEY, since: new Date('2025-12-31T23:45:00Z') };

let db: IntegrationDatabase;
let unitOfWork: PostgresUnitOfWork;
let throttle: PostgresLoginThrottleRepository;
let audit: PostgresAuditRepository;

beforeEach(async () => {
  db = await startIntegrationDatabase();
  await db.migrate();
  unitOfWork = db.unitOfWork;
  throttle = new PostgresLoginThrottleRepository(unitOfWork);
  audit = new PostgresAuditRepository(unitOfWork);
});

afterEach(async () => {
  await db.close();
});

/** Appends one audit row of the given event in its own unit. */
async function append(
  event: 'login_failed' | 'password_change_failed' | 'attempt_throttled',
  occurredAt = NOW,
  username = KEY.username,
  address = KEY.address,
): Promise<void> {
  await unitOfWork.run(async () => {
    await audit.append({
      businessId: null,
      event,
      actorUserId: null,
      username,
      address,
      occurredAt,
    });
  });
}

async function count() {
  return await unitOfWork.run(async () => await throttle.countFailures(WINDOW));
}

/**
 * Keeps the throttle of a key taken from another connection, the way a request
 * inside its critical section holds it, and returns the handle that releases it.
 */
async function holdThrottle(key: {
  username: string;
  address: string;
}): Promise<() => Promise<void>> {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let acquired: () => void = () => undefined;
  const isAcquired = new Promise<void>((resolve) => {
    acquired = resolve;
  });

  const holder = unitOfWork.run(async () => {
    const locked = await throttle.tryLock(key);
    expect(locked).toBe(true);
    acquired();
    await held;
  });
  await isAcquired;

  return async () => {
    release();
    await holder;
  };
}

describe('PostgresLoginThrottleRepository count (S3, S22, S24)', () => {
  it('counts the failed logins and the failed own-password changes', async () => {
    await append('login_failed');
    await append('password_change_failed');

    await expect(count()).resolves.toMatchObject({ failures: 2 });
  });

  it('does not count attempt_throttled rows', async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await append('attempt_throttled');
    }

    // A refused attempt must never extend the limit it just reached (S24).
    await expect(count()).resolves.toMatchObject({ failures: 0, oldestFailureAt: null });
  });

  it('forgets failures that fell out of the window', async () => {
    await append('login_failed', new Date('2025-12-31T22:00:00Z'));

    await expect(count()).resolves.toMatchObject({ failures: 0, oldestFailureAt: null });
  });

  it('counts a failure recorded for the address with another username', async () => {
    await append('login_failed', NOW, 'beto', KEY.address);

    await expect(count()).resolves.toMatchObject({ failures: 1 });
  });

  it('reports the count and the oldest instant of each bucket, not only of the union (S3, S23)', async () => {
    const ofUsername = new Date('2025-12-31T23:55:00Z');
    const ofAddress = new Date('2025-12-31T23:52:00Z');
    // One failure of this username from another address and one of another
    // username from this address: the union is two, each bucket one.
    await append('login_failed', ofUsername, KEY.username, '10.0.0.7');
    await append('login_failed', ofAddress, 'beto', KEY.address);

    const state = await count();

    expect(state).toMatchObject({ failures: 2, usernameFailures: 1, addressFailures: 1 });
    expect(state.oldestUsernameFailureAt?.toISOString()).toBe(ofUsername.toISOString());
    expect(state.oldestAddressFailureAt?.toISOString()).toBe(ofAddress.toISOString());
    expect(state.oldestFailureAt?.toISOString()).toBe(ofAddress.toISOString());
  });

  it('reports the oldest failure of the window, not the latest (S23)', async () => {
    const oldest = new Date('2025-12-31T23:50:00Z');
    const latest = new Date('2025-12-31T23:59:00Z');
    await append('login_failed', latest);
    await append('login_failed', oldest);
    // Outside the window: never the answer, the window clears by the oldest one.
    await append('login_failed', new Date('2025-12-31T22:00:00Z'));

    const state = await count();

    expect(state.failures).toBe(2);
    expect(state.oldestFailureAt?.toISOString()).toBe(oldest.toISOString());
  });
});

describe('PostgresLoginThrottleRepository tryLock (S3, S23)', () => {
  it('grants the throttle to one connection and refuses the other instead of queueing it', async () => {
    const release = await holdThrottle(KEY);

    // S23: an attempt that finds the throttle taken does not wait for it. It gets
    // `false` after a bounded number of non-blocking claims, not after the holder
    // commits.
    const startedAt = Date.now();
    const refused = await unitOfWork.run(async () => await throttle.tryLock(KEY));
    const elapsed = Date.now() - startedAt;
    expect(refused).toBe(false);
    expect(elapsed).toBeLessThan(2_000);

    await release();

    // Free again: the next unit claims it and reads what the holder committed.
    await expect(unitOfWork.run(async () => await throttle.tryLock(KEY))).resolves.toBe(true);
  });

  it('lets the second attempt count what the first one committed after releasing it', async () => {
    const release = await holdThrottle(KEY);
    // While the throttle is taken, a failure that the holder has already written
    // is visible to every other connection (the row is committed, the lock is not
    // what holds the count).
    await append('login_failed');
    await release();

    const state = await unitOfWork.run(async () => {
      expect(await throttle.tryLock(KEY)).toBe(true);
      return await throttle.countFailures(WINDOW);
    });
    expect(state.failures).toBe(1);
  });

  it('grants a key of another username and another address at the same time', async () => {
    const release = await holdThrottle(KEY);

    await expect(
      unitOfWork.run(async () => await throttle.tryLock({ username: 'beto', address: '10.0.0.6' })),
    ).resolves.toBe(true);

    await release();
  });

  it('refuses a pair that shares only the address with the holder (decision 0007 order)', async () => {
    const release = await holdThrottle(KEY);

    await expect(
      unitOfWork.run(
        async () => await throttle.tryLock({ username: 'beto', address: KEY.address }),
      ),
    ).resolves.toBe(false);

    await release();
  });
});
