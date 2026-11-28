import type { HealthResponse } from '@mipyme-os/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startFakePostgres, type FakePostgres } from './fake-postgres.test-support';
import { bootTestApp, closedPort, getJson, TEST_APP_NAME, testConfig, type TestApp } from '../testing/app-harness.test-support';

let app: TestApp | undefined;
let database: FakePostgres | undefined;

afterEach(async () => {
  await app?.close();
  await database?.close();
  app = undefined;
  database = undefined;
  vi.restoreAllMocks();
});

describe('GET /api/v1/health', () => {
  it('reports ok when PostgreSQL answers, with HTTP 200', async () => {
    database = await startFakePostgres('authenticate');
    app = await bootTestApp(testConfig({ databaseUrl: database.databaseUrl }));

    const response = await getJson(`${app.baseUrl}/api/v1/health`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    const body = response.body as HealthResponse;
    expect(body).toMatchObject({
      app: TEST_APP_NAME,
      status: 'ok',
      checks: { database: { status: 'up' } },
    });
    expect(typeof body.uptimeSeconds).toBe('number');
    expect(typeof body.checks.database.latencyMs).toBe('number');
  });

  it('reports degraded with HTTP 200 when PostgreSQL is unreachable, so probes never hide a live API', async () => {
    const port = await closedPort();
    app = await bootTestApp(
      testConfig({ databaseUrl: `postgres://mipyme:clave@127.0.0.1:${port}/mipyme`, databaseProbeTimeoutMs: 250 }),
    );

    const response = await getJson(`${app.baseUrl}/api/v1/health`);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      status: 'degraded',
      checks: { database: { status: 'down' } },
    });
  });

  it('does not leak the connection string or a stack trace', async () => {
    const port = await closedPort();
    app = await bootTestApp(
      testConfig({ databaseUrl: `postgres://mipyme:clave@127.0.0.1:${port}/mipyme`, databaseProbeTimeoutMs: 250 }),
    );

    const response = await getJson(`${app.baseUrl}/api/v1/health`);

    const serialized = JSON.stringify(response.body);
    expect(serialized).not.toContain('postgres://');
    expect(serialized).not.toContain('clave');
    expect(serialized).not.toContain('stack');
  });

  it('answers with a request id header and echoes a valid incoming one', async () => {
    database = await startFakePostgres('authenticate');
    app = await bootTestApp(testConfig({ databaseUrl: database.databaseUrl }));

    const generated = await getJson(`${app.baseUrl}/api/v1/health`);
    expect(generated.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/i);

    const incoming = 'feedface-0000-4000-8000-00000000cafe';
    const echoed = await getJson(`${app.baseUrl}/api/v1/health`, {
      headers: { 'x-request-id': incoming },
    });
    expect(echoed.headers.get('x-request-id')).toBe(incoming);
  });

  it('writes a structured JSON log line with request id and latency for every request', async () => {
    database = await startFakePostgres('authenticate');
    app = await bootTestApp(testConfig({ databaseUrl: database.databaseUrl, logLevel: 'info' }));
    const written: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array): boolean => {
      written.push(chunk.toString());
      return true;
    });

    await getJson(`${app.baseUrl}/api/v1/health`);

    const events = written
      .flatMap((line) => line.split('\n'))
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry['msg'] === 'http.request');

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      level: 'info',
      method: 'GET',
      path: '/api/v1/health',
      statusCode: 200,
    });
    expect(typeof events[0]?.['requestId']).toBe('string');
    expect(typeof events[0]?.['durationMs']).toBe('number');
  });
});
