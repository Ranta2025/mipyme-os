import 'reflect-metadata';
import { VersioningType } from '@nestjs/common';
import type { INestApplication, Type } from '@nestjs/common';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import { createAppModule } from './app.module';
import { type AppConfig, loadAppConfig } from './platform/config/app.config';
import { AllExceptionsFilter } from './platform/http/all-exceptions.filter';
import { JsonLoggerService } from './platform/logging/json-logger.service';
import {
  type HttpRequestLike,
  type HttpResponseLike,
  RequestLoggingMiddleware,
} from './platform/logging/request-logging.middleware';

/** All routes live under `/api/v1`; future versions add `v2` next to it. */
export const API_PREFIX = 'api';
export const API_VERSION = '1';

export interface ApplicationHandle {
  readonly app: INestApplication;
  readonly logger: JsonLoggerService;
}

/**
 * Everything the API does to an application, in one place so the e2e tests run
 * the same prefix, versioning, request logging and error handling as production.
 */
export function configureApplication(app: INestApplication, logger: JsonLoggerService): void {
  app.setGlobalPrefix(API_PREFIX);
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: API_VERSION });

  const middleware = new RequestLoggingMiddleware(logger);
  app.use((request: HttpRequestLike, response: HttpResponseLike, next: () => void) =>
    middleware.use(request, response, next),
  );

  app.useGlobalFilters(new AllExceptionsFilter(app.get(HttpAdapterHost), logger));
}

/**
 * Boots the application without listening on a port. Tests use this to get a
 * real Nest app on a random port; `start` adds the environment and the port.
 */
export async function createApplication(
  config: AppConfig,
  extraControllers: readonly Type<unknown>[] = [],
): Promise<ApplicationHandle> {
  const logger = new JsonLoggerService(config.logLevel);
  const app = await NestFactory.create(
    createAppModule({
      config,
      extraControllers,
      // A database pool failure is reported, never thrown: it must not crash the
      // API (S23, S34). Safe fields only, see `describePoolError`.
      onPoolError: (report) => logger.record('error', 'database.pool.error', { ...report }),
    }),
    { logger },
  );
  configureApplication(app, logger);
  return { app, logger };
}

export interface RunningApplication extends ApplicationHandle {
  readonly port: number;
}

/**
 * Production/dev entry point: validates the environment first, so an invalid
 * configuration never reaches `listen` and never serves a single request.
 */
export async function start(env: NodeJS.ProcessEnv = process.env): Promise<RunningApplication> {
  const config = loadAppConfig(env);
  const handle = await createApplication(config);
  await handle.app.listen(config.port);
  return { ...handle, port: config.port };
}
