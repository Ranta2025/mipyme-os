import { Module } from '@nestjs/common';
import type { DynamicModule, Type } from '@nestjs/common';
import { IdentityModule } from './modules/identity';
import type { AppConfig } from './platform/config/app.config';
import { PlatformModule } from './platform/platform.module';

/**
 * Composition root. Business modules are registered here as their phase arrives;
 * today the identity block (first run, login, sessions) next to the platform.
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
}

export function createAppModule(options: AppModuleOptions): DynamicModule {
  return {
    module: AppModule,
    imports: [PlatformModule.forRoot(options.config), IdentityModule],
    controllers: [...(options.extraControllers ?? [])],
  };
}
