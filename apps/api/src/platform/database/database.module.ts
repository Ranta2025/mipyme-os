import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { UnitOfWork } from '../../kernel/unit-of-work';
import type { AppConfig } from '../config/app.config';
import { PostgresConnection } from './postgres-connection';
import { PostgresUnitOfWork } from './postgres-unit-of-work';

/**
 * Database wiring: one pool, one drizzle client and the `UnitOfWork` port bound
 * to its PostgreSQL adapter. Business modules receive the port, never the client.
 *
 * It takes the validated configuration instead of reading `process.env`, so the
 * tests boot the real wiring with their own values.
 */
@Module({})
export class DatabaseModule {
  static forRoot(config: Pick<AppConfig, 'databaseUrl'>): DynamicModule {
    return {
      module: DatabaseModule,
      providers: [
        {
          provide: PostgresConnection,
          useFactory: () => new PostgresConnection({ databaseUrl: config.databaseUrl }),
        },
        {
          provide: PostgresUnitOfWork,
          useFactory: (connection: PostgresConnection) => new PostgresUnitOfWork(connection.database),
          inject: [PostgresConnection],
        },
        { provide: UnitOfWork, useExisting: PostgresUnitOfWork },
      ],
      exports: [PostgresConnection, PostgresUnitOfWork, UnitOfWork],
    };
  }
}
