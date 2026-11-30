import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import {
  startIntegrationDatabase,
  type IntegrationDatabase,
} from '../../../platform/testing/integration-database.test-support';
import { PostgresAuditRepository } from './postgres-audit.repository';
import { PostgresLoginThrottleRepository } from './postgres-login-throttle.repository';

/**
 * The throttle against PostgreSQL (S3, S22, S24).
 *
 * The use case tests prove the rule with fakes; these prove what only the server
 * can: which events the count reads, and that the advisory lock of an attempt
 * really serialises two connections, so the second attempt sees the failure the
 * first one committed (reserve, then verify).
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

async function count(): Promise<number> {
  return await unitOfWork.run(async () => await throttle.countFailures(WINDOW));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Waits until the server reports a session of this database waiting on an advisory lock. */
async function waitForAdvisoryWait(): Promise<void> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const waiting = await db.query<{ waiting: number }>(
      `select count(*)::int as waiting
         from pg_stat_activity
        where datname = current_database()
          and wait_event_type = 'Lock'
          and wait_event = 'advisory'`,
    );
    if ((waiting.rows[0]?.waiting ?? 0) > 0) {
      return;
    }
    await sleep(10);
  }
  throw new Error('la segunda transacción nunca esperó el candado de admisión');
}

/** Whether a promise already settled, without waiting for it. */
function settled(promise: Promise<unknown>): Promise<boolean> {
  return Promise.race([
    promise.then(() => true).catch(() => true),
    sleep(0).then(() => false),
  ]);
}

describe('PostgresLoginThrottleRepository count (S3, S22, S24)', () => {
  it('counts the failed logins and the failed own-password changes', async () => {
    await append('login_failed');
    await append('password_change_failed');

    await expect(count()).resolves.toBe(2);
  });

  it('does not count attempt_throttled rows', async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await append('attempt_throttled');
    }

    // A refused attempt must never extend the limit it just reached (S24).
    await expect(count()).resolves.toBe(0);
  });

  it('forgets failures that fell out of the window', async () => {
    await append('login_failed', new Date('2025-12-31T22:00:00Z'));

    await expect(count()).resolves.toBe(0);
  });

  it('counts a failure recorded for the address with another username', async () => {
    await append('login_failed', NOW, 'beto', KEY.address);

    await expect(count()).resolves.toBe(1);
  });
});

describe('PostgresLoginThrottleRepository lock (S3, S23)', () => {
  it('serialises two connections, so the second attempt sees the first committed failure', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });

    // A unit that keeps the advisory lock, like the admission of a request that
    // is still inside its critical section.
    const firstAttempt = unitOfWork.run(async () => {
      await throttle.lock(KEY);
      await audit.append({
        businessId: null,
        event: 'login_failed',
        actorUserId: null,
        username: KEY.username,
        address: KEY.address,
        occurredAt: NOW,
      });
      await held;
    });

    // Another connection asks for the same lock: it cannot enter until the first
    // unit commits.
    const secondAttempt = unitOfWork.run(async () => {
      await throttle.lock(KEY);
      return await throttle.countFailures(WINDOW);
    });
    await waitForAdvisoryWait();
    await expect(settled(secondAttempt)).resolves.toBe(false);

    release();
    await firstAttempt;
    await expect(secondAttempt).resolves.toBe(1);
  });

  it('does not block an attempt of another username and another address', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const firstAttempt = unitOfWork.run(async () => {
      await throttle.lock(KEY);
      await held;
    });
    await sleep(20);

    await expect(
      unitOfWork.run(async () =>
        await throttle.lock({ username: 'beto', address: '10.0.0.6' }),
      ),
    ).resolves.toBeUndefined();

    release();
    await firstAttempt;
  });
});
