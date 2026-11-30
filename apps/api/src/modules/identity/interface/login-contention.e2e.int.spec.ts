import { sql } from 'drizzle-orm';
import { IDENTITY_PATHS } from '@mipyme-os/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  bootTestApp,
  getJson,
  testConfig,
  type HttpResponse,
  type TestApp,
} from '../../../platform/testing/app-harness.test-support';
import {
  startIntegrationDatabase,
  type IntegrationDatabase,
} from '../../../platform/testing/integration-database.test-support';

/**
 * The login hot path under contention (S3, S23, S24).
 *
 * The shipped stack answers a burst badly when every attempt needs a database
 * connection to be refused: 3000 attempts against a pool of 10 spend seconds in
 * the pool queue and the ones that never get a connection die with a 500 (a pool
 * acquire timeout is not the answer S3 fixes for excess attempts). These tests
 * pin the two properties that keep the burst cheap:
 *
 * 1. an attempt that finds the throttle of its username or address taken does not
 *    wait for it: the answer is 429, immediately, and it is audited;
 * 2. a burst is answered with 401/429 only, each refused attempt leaves exactly
 *    one `attempt_throttled` row, and no attempt takes the 5 s deadline S23
 *    allows for the rest of the install to answer.
 *
 * The size of the burst is `IDENTITY_BURST_ATTEMPTS` (default 200), so the
 * committed suite stays cheap while an operator can raise it to the 3000 of S23
 * on a machine that can take it.
 */
const BURST = Number(process.env['IDENTITY_BURST_ATTEMPTS'] ?? 200);
/** S23: session checks and other logins answer under 5 s while the burst runs. */
const DEADLINE_MS = 5_000;
/** An answer that had to wait for a lock is not the fast refusal of S23. */
const FAST_REFUSAL_MS = 2_000;

const OWNER = {
  businessName: 'Bodega La Esquina',
  ownerFullName: 'Ana Pérez',
  username: 'ana',
  password: 'frase segura 123',
};

let app: TestApp;
let db: IntegrationDatabase;

beforeEach(async () => {
  db = await startIntegrationDatabase();
  await db.migrate();
  app = await bootTestApp(
    testConfig({ databaseUrl: db.databaseUrl, logLevel: 'error', loginMaxFailures: 5 }),
  );
});

afterEach(async () => {
  await app.close();
  await db.close();
});

function post(path: string, body: unknown): Promise<HttpResponse> {
  return getJson(`${app.baseUrl}${path}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}

async function setup(): Promise<void> {
  expect((await post(IDENTITY_PATHS.setup, OWNER)).status).toBe(201);
}

/**
 * Keeps the throttle lock of `username` taken from another connection, the way a
 * request that is inside its critical section holds it, and returns the handle
 * that releases it.
 */
async function holdThrottleLock(username: string): Promise<() => Promise<void>> {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let acquired: () => void = () => undefined;
  const isAcquired = new Promise<void>((resolve) => {
    acquired = resolve;
  });

  const holder = db.unitOfWork.run(async () => {
    await db.unitOfWork
      .currentTransaction()
      .execute(sql`select pg_advisory_xact_lock(hashtextextended(${'identity_login:username:' + username}, 0))`);
    acquired();
    await held;
  });
  await isAcquired;

  return async () => {
    release();
    await holder;
  };
}

describe('S23 a refused attempt does not wait for the throttle', () => {
  it('answers 429 right away when another connection holds the throttle lock', async () => {
    await setup();
    const releaseLock = await holdThrottleLock('ana');

    const startedAt = Date.now();
    // The lock is released after a while anyway, so a waiting implementation
    // answers late instead of hanging the suite: the assertion is the refusal,
    // and the time it took.
    const timer = setTimeout(() => void releaseLock(), 6_000);
    const response = await post(IDENTITY_PATHS.login, { username: 'ana', password: 'mala' });
    const elapsed = Date.now() - startedAt;
    clearTimeout(timer);
    await releaseLock();

    expect(elapsed).toBeLessThan(FAST_REFUSAL_MS);
    expect(response.status).toBe(429);

    // S24: the refusal is audited, once.
    const rows = await db.query<{ event: string; total: number }>(
      `select event, count(*)::int as total from identity_audit_log
        where event in ('login_failed', 'attempt_throttled')
        group by event`,
    );
    const byEvent = Object.fromEntries(rows.rows.map((row) => [row.event, row.total]));
    expect(byEvent['attempt_throttled']).toBe(1);
    expect(byEvent['login_failed']).toBeUndefined();
  });

  it('answers 429 only, quickly, however big the burst is', async () => {
    await setup();

    // Without the fast refusal every attempt needs a pooled connection before it
    // can be told 429, so a burst this big waits in the pool queue and part of it
    // dies on the acquire timeout with a 500 (the reported failure of S23).
    const startedAt = Date.now();
    const results = await Promise.all(
      Array.from({ length: BURST }, async () => {
        const attemptStartedAt = Date.now();
        const response = await post(IDENTITY_PATHS.login, {
          username: 'ana',
          password: 'mala',
        });
        return { status: response.status, ms: Date.now() - attemptStartedAt };
      }),
    );
    const elapsed = Date.now() - startedAt;

    const statuses = results.map((result) => result.status);
    const latencies = results.map((result) => result.ms).sort((left, right) => left - right);
    const percentile = (share: number): number =>
      latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * share))] ?? 0;
    const distribution = `n=${BURST} p50=${percentile(0.5)}ms p95=${percentile(0.95)}ms max=${
      latencies.at(-1) ?? 0
    }ms total=${elapsed}ms 401=${
      statuses.filter((status) => status === 401).length
    } 429=${statuses.filter((status) => status === 429).length} 5xx=${
      statuses.filter((status) => status >= 500).length
    }`;

    expect(statuses.filter((status) => status >= 500), distribution).toEqual([]);
    expect(
      statuses.every((status) => status === 401 || status === 429),
      distribution,
    ).toBe(true);
    expect(statuses.filter((status) => status === 401).length, distribution).toBeLessThanOrEqual(5);
    expect(percentile(0.95), distribution).toBeLessThan(DEADLINE_MS);

    // S24: exactly one row per refused attempt, whatever the size of the burst.
    const rows = await db.query<{ event: string; total: number }>(
      `select event, count(*)::int as total from identity_audit_log
        where event in ('login_failed', 'attempt_throttled')
        group by event`,
    );
    const byEvent = Object.fromEntries(rows.rows.map((row) => [row.event, row.total]));
    expect(byEvent['attempt_throttled'], distribution).toBe(
      statuses.filter((status) => status === 429).length,
    );
    expect(byEvent['login_failed'], distribution).toBe(
      statuses.filter((status) => status === 401).length,
    );
  });
});
