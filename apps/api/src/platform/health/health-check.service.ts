import type { DatabaseProbe } from './database-probe.port';

export interface HealthReport {
  /** `degraded` means the API answers but a dependency does not. */
  readonly status: 'ok' | 'degraded';
  readonly uptimeSeconds: number;
  readonly database: {
    readonly status: 'up' | 'down';
    readonly latencyMs: number;
  };
}

/**
 * Health use case. A plain class with no Nest decorators: the module builds it
 * with `useFactory` and the unit/e2e tests can replace the database probe with a
 * fake, so nothing here depends on a running PostgreSQL.
 */
export class HealthCheckService {
  constructor(
    private readonly probe: DatabaseProbe,
    private readonly startedAtMs: number = Date.now(),
    private readonly now: () => number = Date.now,
  ) {}

  async check(): Promise<HealthReport> {
    const database = await this.probe.check();
    return {
      status: database.status === 'up' ? 'ok' : 'degraded',
      uptimeSeconds: Math.max(0, Math.floor((this.now() - this.startedAtMs) / 1000)),
      database: { status: database.status, latencyMs: database.latencyMs },
    };
  }
}
