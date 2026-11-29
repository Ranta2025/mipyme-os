import { Controller, Get } from '@nestjs/common';
import type { HealthResponse } from '@mipyme-os/contracts';
import { HealthCheckService } from './health-check.service';
import { Public } from '../http/public-route';

export const APP_NAME = 'MiPyME OS API';

/**
 * `GET /api/v1/health` (the global prefix `api` plus URI version `1`).
 *
 * Always answers HTTP 200: the status lives in the body, so a probe can tell
 * "the API is up and the database is down" (`degraded`) from "the API is down"
 * (no answer at all). See the README for the probe contract.
 *
 * It is public (S5): a probe has no session, and the whole point of the endpoint
 * is to answer when nobody is signed in.
 */
@Public()
@Controller('health')
export class HealthController {
  constructor(private readonly healthCheck: HealthCheckService) {}

  @Get()
  async getHealth(): Promise<HealthResponse> {
    const report = await this.healthCheck.check();
    return {
      app: APP_NAME,
      status: report.status,
      uptimeSeconds: report.uptimeSeconds,
      checks: { database: report.database },
    };
  }
}
