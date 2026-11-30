import type { ApiErrorEnvelope, HealthResponse } from '@mipyme-os/contracts';
import { IDENTITY_PATHS } from '@mipyme-os/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bootTestApp, getJson, testConfig, type TestApp } from '../testing/app-harness.test-support';
import {
  type IntegrationDatabase,
  startIntegrationDatabase,
} from '../testing/integration-database.test-support';
import { databaseTargetOf, startTcpRelay, type TcpRelay } from '../testing/tcp-relay.test-support';

/**
 * S34: PostgreSQL going away must not take the API with it, and its return must
 * not need any container restart.
 *
 * The integration suite cannot stop the server it shares with the rest of the
 * run, so a TCP relay stands in front of it: the application connects to the
 * relay, and `stop()` cuts every connection and refuses new ones, which is what a
 * stopped PostgreSQL looks like from the application — pooled clients drop and a
 * new connection is refused. `start()` brings it back on the same address.
 *
 * What is proven: the process stays up, a request that needs the database answers
 * with the error envelope (never with the driver's text, which carries the SQL, its
 * parameters and the connection string), health reports `degraded`, and the same
 * application instance serves the request again once the database returns.
 */

const DEGRADED_PROBE_TIMEOUT_MS = 400;
const RECOVERY_DEADLINE_MS = 10_000;
const RECOVERY_POLL_MS = 100;

let database: IntegrationDatabase | undefined;
let relay: TcpRelay | undefined;
let app: TestApp | undefined;
let logs: { lines(): Record<string, unknown>[]; restore(): void } | undefined;

/** JSON object or not: the log lines are objects, a partial write is not. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** JSON lines the application writes to stdout/stderr during one test. */
function captureApplicationLogs(): { lines(): Record<string, unknown>[]; restore(): void } {
  const written: string[] = [];
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk): boolean => {
    written.push(chunk.toString());
    return true;
  });
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((chunk): boolean => {
    written.push(chunk.toString());
    return true;
  });

  return {
    lines: () =>
      written
        .join('')
        .split('\n')
        .filter((line) => line.startsWith('{'))
        .flatMap((line) => {
          try {
            const parsed: unknown = JSON.parse(line);
            return isRecord(parsed) ? [parsed] : [];
          } catch {
            return [];
          }
        }),
    restore: () => {
      stdout.mockRestore();
      stderr.mockRestore();
    },
  };
}

beforeEach(async () => {
  database = await startIntegrationDatabase();
  await database.migrate();
});

afterEach(async () => {
  await app?.close();
  await relay?.close();
  await database?.close();
  logs?.restore();
  app = undefined;
  relay = undefined;
  database = undefined;
  logs = undefined;
});

function baseUrl(): string {
  if (app === undefined) {
    throw new Error('la aplicación no está levantada');
  }
  return app.baseUrl;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Polls the endpoint while the pool opens its next connection. */
async function waitForSetupStatus(expected: number): Promise<number> {
  const deadline = Date.now() + RECOVERY_DEADLINE_MS;
  let last = 0;
  while (Date.now() < deadline) {
    const response = await getJson(`${baseUrl()}${IDENTITY_PATHS.setupStatus}`);
    last = response.status;
    if (last === expected) {
      return last;
    }
    await sleep(RECOVERY_POLL_MS);
  }
  return last;
}

describe('the API when PostgreSQL is down (S34)', () => {
  it('stays up, answers with the envelope, reports degraded and recovers without a restart', async () => {
    const target = db();
    const upstream = databaseTargetOf(
      // The owner URL and the application URL share host and port.
      target.ownerDatabaseUrl,
    );
    relay = await startTcpRelay(upstream);
    logs = captureApplicationLogs();
    app = await bootTestApp(
      testConfig({
        databaseUrl: relay.urlFor(target.databaseUrl),
        databaseProbeTimeoutMs: DEGRADED_PROBE_TIMEOUT_MS,
        logLevel: 'error',
      }),
    );

    // 1. Reachable through the relay: the application works.
    const before = await getJson(`${baseUrl()}${IDENTITY_PATHS.setupStatus}`);
    expect(before.status).toBe(200);

    // 2. PostgreSQL "stops": every connection is cut and new ones are refused.
    await relay.stop();

    // The pool reports the failure with the class and the SQLSTATE and nothing
    // else, instead of letting the unhandled `error` event end the process.
    await vi.waitFor(
      () => {
        const poolErrors = (logs?.lines() ?? []).filter(
          (line) => line['msg'] === 'database.pool.error',
        );
        expect(poolErrors.length).toBeGreaterThan(0);
      },
      { timeout: 5_000 },
    );
    for (const line of (logs?.lines() ?? []).filter(
      (entry) => entry['msg'] === 'database.pool.error',
    )) {
      expect(Object.keys(line).sort()).toEqual(
        expect.arrayContaining(['level', 'msg', 'time', 'errorClass']),
      );
      const serialized = JSON.stringify(line);
      for (const leak of ['Connection terminated', 'ECONNRESET', 'postgres://', 'password']) {
        expect(serialized, leak).not.toContain(leak);
      }
    }

    const down = await getJson(`${baseUrl()}${IDENTITY_PATHS.setupStatus}`);
    expect(down.status).toBe(500);
    const envelope = down.body as ApiErrorEnvelope;
    expect(envelope.error).toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'Ocurrió un error inesperado. Inténtalo de nuevo más tarde.',
    });
    // An unhandled pool error would have killed the process before this answer.
    // The envelope carries no driver text: no host, no connection string, no
    // statement, no credential of the database.
    const serialized = JSON.stringify(down.body);
    for (const leak of [
      'ECONNREFUSED',
      'connect ECONNREFUSED',
      'postgres://',
      'password',
      target.applicationRole,
      'identity_audit_log',
      'Failed query',
      'stack',
    ]) {
      expect(serialized, leak).not.toContain(leak);
    }

    // 3. The API is alive and says what is broken: the database, not the API.
    const health = await getJson(`${baseUrl()}/api/v1/health`);
    expect(health.status).toBe(200);
    expect(health.body as HealthResponse).toMatchObject({
      status: 'degraded',
      checks: { database: { status: 'down' } },
    });

    // 4. PostgreSQL "returns": the same process serves the request again, with no
    //    container restart and no re-deploy.
    await relay.start();
    expect(await waitForSetupStatus(200)).toBe(200);

    const healed = await getJson(`${baseUrl()}/api/v1/health`);
    expect(healed.body).toMatchObject({ status: 'ok', checks: { database: { status: 'up' } } });
  }, 60_000);
});
function db(): IntegrationDatabase {
  if (database === undefined) {
    throw new Error('la base de integración no está levantada');
  }
  return database;
}
