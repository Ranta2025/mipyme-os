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
import type { ComboRepository } from './application/ports/combo.repository';
import { COMBO_REPOSITORY } from './application/ports/combo.repository';
import type { ProductRepository } from './application/ports/product.repository';
import { PRODUCT_REPOSITORY } from './application/ports/product.repository';
import type { ProductStockUsage } from './application/ports/product-stock-usage.port';
import { PRODUCT_STOCK_USAGE } from './application/ports/product-stock-usage.port';
import type { UnitRepository } from './application/ports/unit.repository';
import { UNIT_REPOSITORY } from './application/ports/unit.repository';
import type { VariantRepository } from './application/ports/variant.repository';
import { VARIANT_REPOSITORY } from './application/ports/variant.repository';
import type { PriceListRepository } from './application/ports/price-list.repository';
import { PRICE_LIST_REPOSITORY } from './application/ports/price-list.repository';
import type { PriceRepository } from './application/ports/price.repository';
import { PRICE_REPOSITORY } from './application/ports/price.repository';
import { BARCODE_SERVICE, BarcodeService } from './application/barcode.service';
import { CATEGORY_SERVICE, CategoryService } from './application/category.service';
import { COMBO_SERVICE, ComboService } from './application/combo.service';
import { PRICE_LIST_SERVICE, PriceListService } from './application/price-list.service';
import { PRICE_SERVICE, PriceService } from './application/price.service';
import {
  PRICE_RESOLUTION_SERVICE,
  PriceResolutionService,
} from './application/price-resolution.service';
import { PRODUCT_SERVICE, ProductService } from './application/product.service';
import { UNIT_SERVICE, UnitService } from './application/unit.service';
import { VARIANT_SERVICE, VariantService } from './application/variant.service';
import { CLOCK, type Clock } from './domain/ports/clock.port';
import { PostgresBarcodeRepository } from './infrastructure/postgres-barcode.repository';
import { PostgresCatalogActorRepository } from './infrastructure/postgres-catalog-actor.repository';
import { PostgresCatalogAuditRepository } from './infrastructure/postgres-catalog-audit.repository';
import { PostgresCategoryRepository } from './infrastructure/postgres-category.repository';
import { PostgresComboRepository } from './infrastructure/postgres-combo.repository';
import { PostgresPriceListRepository } from './infrastructure/postgres-price-list.repository';
import { PostgresPriceRepository } from './infrastructure/postgres-price.repository';
import { PostgresProductRepository } from './infrastructure/postgres-product.repository';
import { PostgresUnitRepository } from './infrastructure/postgres-unit.repository';
import { PostgresVariantRepository } from './infrastructure/postgres-variant.repository';
import { SystemClock } from './infrastructure/system-clock';
import { BarcodesController } from './interface/barcodes.controller';
import { CatalogNoStoreMiddleware } from './interface/catalog-no-store.middleware';
import { CategoriesController } from './interface/categories.controller';
import { ProductComboController } from './interface/combos.controller';
import { PriceListsController } from './interface/price-lists.controller';
import { PricesController } from './interface/prices.controller';
import { ProductsController } from './interface/products.controller';
import { UnitsController } from './interface/units.controller';
import { ProductVariantsController, VariantsController } from './interface/variants.controller';

/**
 * The catalog module: categories, units and conversions, products and barcodes
 * (S8-S12), the variants of a stockable product (S30, S31) and the components of a
 * combo (S32, S33).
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
  controllers: [
    CategoriesController,
    UnitsController,
    ProductsController,
    BarcodesController,
    ProductVariantsController,
    VariantsController,
    ProductComboController,
    PriceListsController,
    PricesController,
  ],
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
      provide: VARIANT_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): VariantRepository =>
        new PostgresVariantRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: COMBO_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): ComboRepository =>
        new PostgresComboRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: PRICE_LIST_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): PriceListRepository =>
        new PostgresPriceListRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: PRICE_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): PriceRepository =>
        new PostgresPriceRepository(unitOfWork),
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
        combos: ComboRepository,
        stockUsage: ProductStockUsage,
        audit: CatalogAuditRepository,
        clock: Clock,
      ): ProductService =>
        new ProductService({
          unitOfWork,
          actors,
          products,
          categories,
          units,
          combos,
          stockUsage,
          audit,
          clock,
        }),
      inject: [
        PostgresUnitOfWork,
        CATALOG_ACTOR_REPOSITORY,
        PRODUCT_REPOSITORY,
        CATEGORY_REPOSITORY,
        UNIT_REPOSITORY,
        COMBO_REPOSITORY,
        PRODUCT_STOCK_USAGE,
        CATALOG_AUDIT_REPOSITORY,
        CLOCK,
      ],
    },
    {
      provide: VARIANT_SERVICE,
      useFactory: (
        unitOfWork: PostgresUnitOfWork,
        actors: CatalogActorRepository,
        products: ProductRepository,
        variants: VariantRepository,
        barcodes: BarcodeRepository,
        combos: ComboRepository,
        audit: CatalogAuditRepository,
        clock: Clock,
      ): VariantService =>
        new VariantService({
          unitOfWork,
          actors,
          products,
          variants,
          barcodes,
          combos,
          audit,
          clock,
        }),
      inject: [
        PostgresUnitOfWork,
        CATALOG_ACTOR_REPOSITORY,
        PRODUCT_REPOSITORY,
        VARIANT_REPOSITORY,
        BARCODE_REPOSITORY,
        COMBO_REPOSITORY,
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
        variants: VariantRepository,
        units: UnitRepository,
        audit: CatalogAuditRepository,
        clock: Clock,
      ): BarcodeService =>
        new BarcodeService({
          unitOfWork,
          actors,
          barcodes,
          products,
          variants,
          units,
          audit,
          clock,
        }),
      inject: [
        PostgresUnitOfWork,
        CATALOG_ACTOR_REPOSITORY,
        BARCODE_REPOSITORY,
        PRODUCT_REPOSITORY,
        VARIANT_REPOSITORY,
        UNIT_REPOSITORY,
        CATALOG_AUDIT_REPOSITORY,
        CLOCK,
      ],
    },
    {
      provide: COMBO_SERVICE,
      useFactory: (
        unitOfWork: PostgresUnitOfWork,
        actors: CatalogActorRepository,
        products: ProductRepository,
        variants: VariantRepository,
        combos: ComboRepository,
        audit: CatalogAuditRepository,
        clock: Clock,
      ): ComboService =>
        new ComboService({ unitOfWork, actors, products, variants, combos, audit, clock }),
      inject: [
        PostgresUnitOfWork,
        CATALOG_ACTOR_REPOSITORY,
        PRODUCT_REPOSITORY,
        VARIANT_REPOSITORY,
        COMBO_REPOSITORY,
        CATALOG_AUDIT_REPOSITORY,
        CLOCK,
      ],
    },
    {
      provide: PRICE_LIST_SERVICE,
      useFactory: (
        unitOfWork: PostgresUnitOfWork,
        actors: CatalogActorRepository,
        priceLists: PriceListRepository,
        audit: CatalogAuditRepository,
        clock: Clock,
      ): PriceListService => new PriceListService({ unitOfWork, actors, priceLists, audit, clock }),
      inject: [
        PostgresUnitOfWork,
        CATALOG_ACTOR_REPOSITORY,
        PRICE_LIST_REPOSITORY,
        CATALOG_AUDIT_REPOSITORY,
        CLOCK,
      ],
    },
    {
      provide: PRICE_SERVICE,
      useFactory: (
        unitOfWork: PostgresUnitOfWork,
        actors: CatalogActorRepository,
        priceLists: PriceListRepository,
        prices: PriceRepository,
        products: ProductRepository,
        variants: VariantRepository,
        units: UnitRepository,
        audit: CatalogAuditRepository,
        clock: Clock,
      ): PriceService =>
        new PriceService({
          unitOfWork,
          actors,
          priceLists,
          prices,
          products,
          variants,
          units,
          audit,
          clock,
        }),
      inject: [
        PostgresUnitOfWork,
        CATALOG_ACTOR_REPOSITORY,
        PRICE_LIST_REPOSITORY,
        PRICE_REPOSITORY,
        PRODUCT_REPOSITORY,
        VARIANT_REPOSITORY,
        UNIT_REPOSITORY,
        CATALOG_AUDIT_REPOSITORY,
        CLOCK,
      ],
    },
    {
      provide: PRICE_RESOLUTION_SERVICE,
      useFactory: (
        unitOfWork: PostgresUnitOfWork,
        priceLists: PriceListRepository,
        prices: PriceRepository,
        products: ProductRepository,
        variants: VariantRepository,
        clock: Clock,
      ): PriceResolutionService =>
        new PriceResolutionService({
          unitOfWork,
          priceLists,
          prices,
          products,
          variants,
          clock,
        }),
      inject: [
        PostgresUnitOfWork,
        PRICE_LIST_REPOSITORY,
        PRICE_REPOSITORY,
        PRODUCT_REPOSITORY,
        VARIANT_REPOSITORY,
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
        'catalog/products/:productId/variants',
        'catalog/products/:productId/combo',
        'catalog/variants/:variantId',
        'catalog/variants/:variantId/deactivate',
        'catalog/variants/:variantId/reactivate',
        'catalog/barcodes/lookup',
        'catalog/barcodes/:barcodeId',
        'catalog/barcodes/:barcodeId/deactivate',
        'catalog/price-lists',
        'catalog/price-lists/:priceListId',
        'catalog/price-lists/:priceListId/default',
        'catalog/price-lists/:priceListId/deactivate',
        'catalog/price-lists/:priceListId/reactivate',
        'catalog/prices',
        'catalog/prices/resolve',
        'catalog/prices/:priceId',
        'catalog/prices/:priceId/end',
      );
  }
}
