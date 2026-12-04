import { Module } from '@nestjs/common';
import type { MiddlewareConsumer, NestModule } from '@nestjs/common';
import { PostgresUnitOfWork } from '../../platform/database/postgres-unit-of-work';
import type { CatalogActorRepository } from './application/ports/catalog-actor.repository';
import { CATALOG_ACTOR_REPOSITORY } from './application/ports/catalog-actor.repository';
import type { CatalogAuditRepository } from './application/ports/catalog-audit.repository';
import { CATALOG_AUDIT_REPOSITORY } from './application/ports/catalog-audit.repository';
import type { BarcodeRepository } from './application/ports/barcode.repository';
import { BARCODE_REPOSITORY } from './application/ports/barcode.repository';
import type { CategoryRepository } from './application/ports/category.repository';
import { CATEGORY_REPOSITORY } from './application/ports/category.repository';
import type { ProductRepository } from './application/ports/product.repository';
import { PRODUCT_REPOSITORY } from './application/ports/product.repository';
import type { UnitRepository } from './application/ports/unit.repository';
import { UNIT_REPOSITORY } from './application/ports/unit.repository';
import {
  BARCODE_SERVICE,
  BarcodeService,
} from './application/barcode.service';
import { CATEGORY_SERVICE, CategoryService } from './application/category.service';
import { PRODUCT_SERVICE, ProductService } from './application/product.service';
import { UNIT_SERVICE, UnitService } from './application/unit.service';
import { CLOCK, type Clock } from './domain/ports/clock.port';
import { PostgresBarcodeRepository } from './infrastructure/postgres-barcode.repository';
import { PostgresCatalogActorRepository } from './infrastructure/postgres-catalog-actor.repository';
import { PostgresCatalogAuditRepository } from './infrastructure/postgres-catalog-audit.repository';
import { PostgresCategoryRepository } from './infrastructure/postgres-category.repository';
import { PostgresProductRepository } from './infrastructure/postgres-product.repository';
import { PostgresUnitRepository } from './infrastructure/postgres-unit.repository';
import { SystemClock } from './infrastructure/system-clock';
import { BarcodesController } from './interface/barcodes.controller';
import { CatalogNoStoreMiddleware } from './interface/catalog-no-store.middleware';
import { CategoriesController } from './interface/categories.controller';
import { ProductsController } from './interface/products.controller';
import { UnitsController } from './interface/units.controller';

/**
 * The catalog module: categories, units and conversions, products and barcodes
 * (S8-S12).
 *
 * The wiring is the hexagonal shape of the project: ports are class tokens the
 * application declares, adapters live in `infrastructure/`, controllers in
 * `interface/`, and the use cases are plain classes built by factories so no Nest
 * decorator leaks into `application/`.
 *
 * The platform is a global module (configuration, `UnitOfWork`, the pool), so this
 * module injects `PostgresUnitOfWork` without importing it and without opening a
 * second pool. The session guard is the global one of the identity module: the
 * catalog only declares, per route, the capability it needs (S12).
 *
 * `Cache-Control: no-store` is applied to every catalog route by a middleware, so
 * the `401` and the `403` carry it too (S12). The paths are listed one by one
 * instead of a wildcard: a wildcard of this Nest version would depend on the
 * router's syntax, and a route that lost the header must be a visible omission.
 */
@Module({
  controllers: [CategoriesController, UnitsController, ProductsController, BarcodesController],
  providers: [
    { provide: CLOCK, useFactory: (): Clock => new SystemClock() },
    {
      provide: CATALOG_ACTOR_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): CatalogActorRepository =>
        new PostgresCatalogActorRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: CATEGORY_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): CategoryRepository =>
        new PostgresCategoryRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: UNIT_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): UnitRepository =>
        new PostgresUnitRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: PRODUCT_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): ProductRepository =>
        new PostgresProductRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: BARCODE_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): BarcodeRepository =>
        new PostgresBarcodeRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: CATALOG_AUDIT_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): CatalogAuditRepository =>
        new PostgresCatalogAuditRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: CATEGORY_SERVICE,
      useFactory: (
        unitOfWork: PostgresUnitOfWork,
        actors: CatalogActorRepository,
        categories: CategoryRepository,
        audit: CatalogAuditRepository,
        clock: Clock,
      ): CategoryService => new CategoryService({ unitOfWork, actors, categories, audit, clock }),
      inject: [
        PostgresUnitOfWork,
        CATALOG_ACTOR_REPOSITORY,
        CATEGORY_REPOSITORY,
        CATALOG_AUDIT_REPOSITORY,
        CLOCK,
      ],
    },
    {
      provide: UNIT_SERVICE,
      useFactory: (
        unitOfWork: PostgresUnitOfWork,
        actors: CatalogActorRepository,
        units: UnitRepository,
        audit: CatalogAuditRepository,
        clock: Clock,
      ): UnitService => new UnitService({ unitOfWork, actors, units, audit, clock }),
      inject: [
        PostgresUnitOfWork,
        CATALOG_ACTOR_REPOSITORY,
        UNIT_REPOSITORY,
        CATALOG_AUDIT_REPOSITORY,
        CLOCK,
      ],
    },
    {
      provide: PRODUCT_SERVICE,
      useFactory: (
        unitOfWork: PostgresUnitOfWork,
        actors: CatalogActorRepository,
        products: ProductRepository,
        categories: CategoryRepository,
        units: UnitRepository,
        audit: CatalogAuditRepository,
        clock: Clock,
      ): ProductService =>
        new ProductService({ unitOfWork, actors, products, categories, units, audit, clock }),
      inject: [
        PostgresUnitOfWork,
        CATALOG_ACTOR_REPOSITORY,
        PRODUCT_REPOSITORY,
        CATEGORY_REPOSITORY,
        UNIT_REPOSITORY,
        CATALOG_AUDIT_REPOSITORY,
        CLOCK,
      ],
    },
    {
      provide: BARCODE_SERVICE,
      useFactory: (
        unitOfWork: PostgresUnitOfWork,
        actors: CatalogActorRepository,
        barcodes: BarcodeRepository,
        products: ProductRepository,
        units: UnitRepository,
        audit: CatalogAuditRepository,
        clock: Clock,
      ): BarcodeService =>
        new BarcodeService({ unitOfWork, actors, barcodes, products, units, audit, clock }),
      inject: [
        PostgresUnitOfWork,
        CATALOG_ACTOR_REPOSITORY,
        BARCODE_REPOSITORY,
        PRODUCT_REPOSITORY,
        UNIT_REPOSITORY,
        CATALOG_AUDIT_REPOSITORY,
        CLOCK,
      ],
    },
  ],
})
export class CatalogModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // The paths are relative to the global prefix and the version, which is what
    // the panel calls (S12).
    consumer
      .apply(CatalogNoStoreMiddleware)
      .forRoutes(
        'catalog/categories',
        'catalog/categories/:categoryId',
        'catalog/categories/:categoryId/deactivate',
        'catalog/categories/:categoryId/reactivate',
        'catalog/units',
        'catalog/units/:unitId',
        'catalog/units/:unitId/deactivate',
        'catalog/units/:unitId/reactivate',
        'catalog/units/:unitId/conversions',
        'catalog/units/:unitId/conversions/:conversionId',
        'catalog/products',
        'catalog/products/:productId',
        'catalog/products/:productId/deactivate',
        'catalog/products/:productId/reactivate',
        'catalog/products/:productId/barcodes',
        'catalog/barcodes/lookup',
        'catalog/barcodes/:barcodeId',
        'catalog/barcodes/:barcodeId/deactivate',
      );
  }
}
