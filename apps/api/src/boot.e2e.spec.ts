import { describe, expect, it } from 'vitest';
import { start } from './bootstrap';
import { EnvironmentValidationError } from './platform/config/app.config';
import { closedPort, getJson } from './platform/testing/app-harness.test-support';

describe('API bootstrap', () => {
  it('refuses to start with an invalid environment and names the variable', async () => {
    await expect(
      start({ DATABASE_URL: 'postgres://mipyme:clave@localhost:5432/mipyme', PORT: 'abc' }),
    ).rejects.toThrow(EnvironmentValidationError);
  });

  it('refuses to start without DATABASE_URL', async () => {
    await expect(start({ PORT: '3000' })).rejects.toThrow(/DATABASE_URL/);
  });

  it('starts with a valid environment and serves the versioned health route', async () => {
    const databasePort = await closedPort();
    const apiPort = await closedPort();
    const running = await start({
      PORT: String(apiPort),
      DATABASE_URL: `postgres://mipyme:clave@127.0.0.1:${databasePort}/mipyme`,
      DATABASE_PROBE_TIMEOUT_MS: '200',
      LOG_LEVEL: 'error',
    });

    try {
      const response = await getJson(`http://127.0.0.1:${apiPort}/api/v1/health`);

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ status: 'degraded' });
    } finally {
      await running.app.close();
    }
  });
});
