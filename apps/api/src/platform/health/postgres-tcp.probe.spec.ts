import { createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import { startFakePostgres } from './fake-postgres.test-support';
import { PostgresTcpProbe } from './postgres-tcp.probe';

const PROTOCOL_VERSION_3 = 196608;

/** A port that was just released, so nothing listens on it. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}

describe('PostgresTcpProbe', () => {
  it('reports up when PostgreSQL answers the startup packet', async () => {
    const database = await startFakePostgres('authenticate');

    try {
      const result = await new PostgresTcpProbe({ databaseUrl: database.databaseUrl, timeoutMs: 500 }).check();

      expect(result.status).toBe('up');
      expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    } finally {
      await database.close();
    }
  });

  it('sends a v3 startup packet with the user and database of DATABASE_URL', async () => {
    const database = await startFakePostgres('authenticate');

    try {
      await new PostgresTcpProbe({ databaseUrl: database.databaseUrl, timeoutMs: 500 }).check();

      const startup = database.received[0];
      expect(startup).toBeDefined();
      expect(startup?.readInt32BE(0)).toBe(startup?.length);
      expect(startup?.readInt32BE(4)).toBe(PROTOCOL_VERSION_3);
      expect(startup?.toString('utf8')).toContain('user\0mipyme\0');
      expect(startup?.toString('utf8')).toContain('database\0mipyme_negocio\0');
    } finally {
      await database.close();
    }
  });

  it('reports down when PostgreSQL rejects the startup packet', async () => {
    const database = await startFakePostgres('reject');

    try {
      const result = await new PostgresTcpProbe({ databaseUrl: database.databaseUrl, timeoutMs: 500 }).check();

      expect(result).toMatchObject({ status: 'down', reason: 'rejected' });
      expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    } finally {
      await database.close();
    }
  });

  it('reports a timeout instead of hanging the health endpoint', async () => {
    const database = await startFakePostgres('silent');

    try {
      const result = await new PostgresTcpProbe({ databaseUrl: database.databaseUrl, timeoutMs: 120 }).check();

      expect(result.status).toBe('down');
      expect(result).toMatchObject({ reason: 'timeout' });
    } finally {
      await database.close();
    }
  });

  it('reports unreachable when nothing listens on the target port', async () => {
    const port = await closedPort();

    const result = await new PostgresTcpProbe({
      databaseUrl: `postgres://mipyme:clave@127.0.0.1:${port}/mipyme`,
      timeoutMs: 300,
    }).check();

    expect(result.status).toBe('down');
    expect(result).toMatchObject({ reason: 'unreachable' });
  });

  it('reports an invalid url instead of throwing', async () => {
    const result = await new PostgresTcpProbe({ databaseUrl: 'mysql://x@y/z', timeoutMs: 300 }).check();

    expect(result.status).toBe('down');
    expect(result).toMatchObject({ reason: 'invalid-url' });
  });
});
