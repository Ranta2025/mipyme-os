import type { Server } from 'node:http';
import { createServer } from 'node:net';
import type { Type } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { type ApplicationHandle, createApplication } from '../../bootstrap';
import type { AppConfig } from '../config/app.config';

/**
 * Harness shared by the HTTP e2e tests. It boots the same application the API
 * boots (same middleware, filter, prefix and versioning) on a random port, so a
 * test never depends on the developer's `PORT` or on a running PostgreSQL.
 */

export const TEST_APP_NAME = 'MiPyME OS API';

export function testConfig(
  overrides: Partial<AppConfig> & Pick<AppConfig, 'databaseUrl'>,
): AppConfig {
  return {
    nodeEnv: 'test',
    port: 3000,
    logLevel: 'error',
    databaseProbeTimeoutMs: 400,
    sessionCookieName: 'mipyme_session',
    sessionAbsoluteTtlSeconds: 43_200,
    sessionIdleTtlSeconds: 1_800,
    sessionCookieSecure: false,
    loginMaxFailures: 5,
    loginThrottleWindowSeconds: 900,
    trustedProxyCidrs: [],
    ...overrides,
  };
}

export interface TestApp {
  readonly app: INestApplication;
  readonly handle: ApplicationHandle;
  readonly baseUrl: string;
  close(): Promise<void>;
}

export async function bootTestApp(
  config: AppConfig,
  extraControllers: Type<unknown>[] = [],
): Promise<TestApp> {
  const handle = await createApplication(config, extraControllers);
  await handle.app.listen(0, '127.0.0.1');
  const server = handle.app.getHttpServer() as unknown as Server;
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;

  return {
    app: handle.app,
    handle,
    baseUrl: `http://127.0.0.1:${port}`,
    close: async () => {
      await handle.app.close();
    },
  };
}

/** A port with nothing listening on it, for the `database down` paths. */
export async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}

export interface HttpResponse {
  readonly status: number;
  readonly body: unknown;
  readonly headers: Headers;
}

export async function getJson(url: string, init?: RequestInit): Promise<HttpResponse> {
  const response = await fetch(url, {
    ...init,
    headers: { accept: 'application/json', ...init?.headers },
  });
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: response.status, body, headers: response.headers };
}
