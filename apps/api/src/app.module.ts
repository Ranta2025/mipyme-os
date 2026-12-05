import { Module } from '@nestjs/common';
import type { DynamicModule, Type } from '@nestjs/common';
import { CatalogModule } from './modules/catalog';
import { IdentityModule } from './modules/identity';
import { InventoryModule } from './modules/inventory';
import type { AppConfig } from './platform/config/app.config';
import type { PoolErrorReport } from './platform/database/postgres-connection';
import { PlatformModule } from './platform/platform.module';

/**
 * Composition root. Business modules are registered here as their phase arrives;
 * today the identity block (first run, login, sessions), the catalog and the inventory
 * block (warehouses, stock, kardex) next to the platform.
 */
@Module({})
export class AppModule {}

export interface AppModuleOptions {
  readonly config: AppConfig;
  /**
   * Controllers that exist only for the HTTP e2e tests (error handling paths).
   * The API itself never passes any.
   */
  readonly extraControllers?: readonly Type<unknown>[];
  /**
   * Where a database pool failure goes (S23, S34). The boot passes the JSON
   * logger; the tests can pass their own sink or nothing at all.
   */
  readonly onPoolError?: (report: PoolErrorReport) => void;
}

export function createAppModule(options: AppModuleOptions): DynamicModule {
  return {
    module: AppModule,
    imports: [
      PlatformModule.forRoot(options.config, options.onPoolError),
      IdentityModule,
      CatalogModule,
      InventoryModule,
    ],
    controllers: [...(options.extraControllers ?? [])],
  };
}
