import { Global, Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from './config/app.config';
import { DatabaseModule } from './database/database.module';
import type { PoolErrorReport } from './database/postgres-connection';
import { DatabaseProbe } from './health/database-probe.port';
import { HealthCheckService } from './health/health-check.service';
import { HealthController } from './health/health.controller';
import { PostgresTcpProbe } from './health/postgres-tcp.probe';

/**
 * Platform module: everything the API needs before any business feature exists
 * (configuration, logging, error handling, health, database). It takes the
 * already validated configuration instead of reading `process.env` itself, so a
 * test can boot the real wiring with its own values.
 *
 * It is global because every feature needs the configuration and the
 * `UnitOfWork` port; a business module that imported it would create a second
 * instance of the database module, and with it a second pool.
 */
@Global()
@Module({})
export class PlatformModule {
  static forRoot(
    config: AppConfig,
    onPoolError?: (report: PoolErrorReport) => void,
  ): DynamicModule {
    return {
      module: PlatformModule,
      imports: [DatabaseModule.forRoot(config, onPoolError)],
      controllers: [HealthController],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        {
          provide: DatabaseProbe,
          useFactory: (appConfig: AppConfig) =>
            new PostgresTcpProbe({
              databaseUrl: appConfig.databaseUrl,
              timeoutMs: appConfig.databaseProbeTimeoutMs,
            }),
          inject: [APP_CONFIG],
        },
        {
          provide: HealthCheckService,
          useFactory: (probe: DatabaseProbe) => new HealthCheckService(probe),
          inject: [DatabaseProbe],
        },
      ],
      exports: [DatabaseModule, APP_CONFIG],
    };
  }
}
