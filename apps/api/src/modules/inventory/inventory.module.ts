import { Global, Module } from '@nestjs/common';
import type { MiddlewareConsumer, NestModule } from '@nestjs/common';
import { PRODUCT_STOCK_USAGE } from '../catalog';
import type { ProductStockUsage } from '../catalog';
import { PostgresUnitOfWork } from '../../platform/database/postgres-unit-of-work';
import type { BranchRepository } from './application/ports/branch.repository';
import { BRANCH_REPOSITORY } from './application/ports/branch.repository';
import type { InventoryActorRepository } from './application/ports/inventory-actor.repository';
import { INVENTORY_ACTOR_REPOSITORY } from './application/ports/inventory-actor.repository';
import type { InventoryAuditRepository } from './application/ports/inventory-audit.repository';
import { INVENTORY_AUDIT_REPOSITORY } from './application/ports/inventory-audit.repository';
import type { InventoryDocumentRepository } from './application/ports/inventory-document.repository';
import { INVENTORY_DOCUMENT_REPOSITORY } from './application/ports/inventory-document.repository';
import type { InventorySettingsRepository } from './application/ports/inventory-settings.repository';
import { INVENTORY_SETTINGS_REPOSITORY } from './application/ports/inventory-settings.repository';
import type { KardexRepository } from './application/ports/kardex.repository';
import { KARDEX_REPOSITORY } from './application/ports/kardex.repository';
import type { OutboxRepository } from './application/ports/outbox.repository';
import { OUTBOX_REPOSITORY } from './application/ports/outbox.repository';
import type { StockBalanceRepository } from './application/ports/stock-balance.repository';
import { STOCK_BALANCE_REPOSITORY } from './application/ports/stock-balance.repository';
import type { StockFactsReader } from './application/ports/stock-facts.reader';
import { STOCK_FACTS_READER } from './application/ports/stock-facts.reader';
import type { StockLayerRepository } from './application/ports/stock-layer.repository';
import { STOCK_LAYER_REPOSITORY } from './application/ports/stock-layer.repository';
import type { WarehouseRepository } from './application/ports/warehouse.repository';
import { WAREHOUSE_REPOSITORY } from './application/ports/warehouse.repository';
import {
  INVENTORY_SETTINGS_SERVICE,
  InventorySettingsService,
} from './application/inventory-settings.service';
import { STOCK_DOCUMENT_SERVICE, StockDocumentService } from './application/stock-document.service';
import { STOCK_REVERSAL_SERVICE, StockReversalService } from './application/stock-reversal.service';
import { STOCK_READ_SERVICE, StockReadService } from './application/stock-read.service';
import { WAREHOUSE_SERVICE, WarehouseService } from './application/warehouse.service';
import { CLOCK, type Clock } from './domain/ports/clock.port';
import { CatalogStockFactsReader } from './infrastructure/catalog-stock-facts.reader';
import { PostgresBranchRepository } from './infrastructure/postgres-branch.repository';
import { PostgresInventoryActorRepository } from './infrastructure/postgres-inventory-actor.repository';
import { PostgresInventoryDocumentRepository } from './infrastructure/postgres-inventory-document.repository';
import { PostgresInventorySettingsRepository } from './infrastructure/postgres-inventory-settings.repository';
import { PostgresKardexRepository } from './infrastructure/postgres-kardex.repository';
import {
  PostgresInventoryAuditRepository,
  PostgresOutboxRepository,
} from './infrastructure/postgres-inventory-trails.repository';
import { PostgresStockBalanceRepository } from './infrastructure/postgres-stock-balance.repository';
import { PostgresStockLayerRepository } from './infrastructure/postgres-stock-layer.repository';
import { PostgresProductStockUsage } from './infrastructure/postgres-product-stock-usage';
import { PostgresWarehouseRepository } from './infrastructure/postgres-warehouse.repository';
import { SystemClock } from './infrastructure/system-clock';
import { InventorySettingsController } from './interface/inventory-settings.controller';
import { InventoryNoStoreMiddleware } from './interface/inventory-no-store.middleware';
import { StockDocumentsController } from './interface/stock-documents.controller';
import { StockReadsController } from './interface/stock-reads.controller';
import { WarehousesController } from './interface/warehouses.controller';

/**
 * The inventory module (S17-S25): warehouses, the negative-stock setting, the posted
 * documents with their FIFO layers and kardex rows, and the stock reads.
 *
 * The wiring is the hexagonal shape of the project: ports are class tokens the
 * application declares, adapters live in `infrastructure/`, controllers in `interface/`,
 * and the use cases are plain classes built by factories so no Nest decorator leaks into
 * `application/`.
 *
 * The platform is a global module (configuration, `UnitOfWork`, the pool), so this module
 * injects `PostgresUnitOfWork` without importing it and without opening a second pool.
 * The session guard is the global one of the identity module: the inventory only
 * declares, per route, the capability it needs (S24).
 *
 * The catalog is reached through one adapter (`CatalogStockFactsReader`) that imports the
 * catalog's public `index.ts`, so products, variants and units never come from a deep
 * import (S7).
 *
 * `Cache-Control: no-store` is applied to every inventory route by a middleware, so the
 * `401` and the `403` carry it too. The paths are listed one by one instead of a
 * wildcard: a wildcard of this Nest version would depend on the router's syntax, and a
 * route that lost the header must be a visible omission.
 *
 * The module is `@Global` for **one** reason: the catalog declares the
 * `ProductStockUsage` port (S23) and this module answers it, and a global provider lets
 * the catalog inject the token without importing this module. Nothing else of the
 * inventory is exported, so the global scope is the single provider below.
 */
@Global()
@Module({
  controllers: [
    WarehousesController,
    InventorySettingsController,
    StockDocumentsController,
    StockReadsController,
  ],
  providers: [
    { provide: CLOCK, useFactory: (): Clock => new SystemClock() },
    {
      provide: INVENTORY_ACTOR_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): InventoryActorRepository =>
        new PostgresInventoryActorRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: BRANCH_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): BranchRepository =>
        new PostgresBranchRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: WAREHOUSE_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): WarehouseRepository =>
        new PostgresWarehouseRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: STOCK_BALANCE_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): StockBalanceRepository =>
        new PostgresStockBalanceRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: STOCK_LAYER_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): StockLayerRepository =>
        new PostgresStockLayerRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: KARDEX_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): KardexRepository =>
        new PostgresKardexRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: INVENTORY_DOCUMENT_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): InventoryDocumentRepository =>
        new PostgresInventoryDocumentRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: INVENTORY_SETTINGS_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): InventorySettingsRepository =>
        new PostgresInventorySettingsRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: OUTBOX_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): OutboxRepository =>
        new PostgresOutboxRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: INVENTORY_AUDIT_REPOSITORY,
      useFactory: (unitOfWork: PostgresUnitOfWork): InventoryAuditRepository =>
        new PostgresInventoryAuditRepository(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: STOCK_FACTS_READER,
      useFactory: (unitOfWork: PostgresUnitOfWork): StockFactsReader =>
        new CatalogStockFactsReader(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      // S23: the port the catalog declares and this module implements.
      provide: PRODUCT_STOCK_USAGE,
      useFactory: (unitOfWork: PostgresUnitOfWork): ProductStockUsage =>
        new PostgresProductStockUsage(unitOfWork),
      inject: [PostgresUnitOfWork],
    },
    {
      provide: WAREHOUSE_SERVICE,
      useFactory: (
        unitOfWork: PostgresUnitOfWork,
        actors: InventoryActorRepository,
        warehouses: WarehouseRepository,
        branches: BranchRepository,
        audit: InventoryAuditRepository,
        clock: Clock,
      ): WarehouseService =>
        new WarehouseService({ unitOfWork, actors, warehouses, branches, audit, clock }),
      inject: [
        PostgresUnitOfWork,
        INVENTORY_ACTOR_REPOSITORY,
        WAREHOUSE_REPOSITORY,
        BRANCH_REPOSITORY,
        INVENTORY_AUDIT_REPOSITORY,
        CLOCK,
      ],
    },
    {
      provide: INVENTORY_SETTINGS_SERVICE,
      useFactory: (
        unitOfWork: PostgresUnitOfWork,
        actors: InventoryActorRepository,
        settings: InventorySettingsRepository,
        audit: InventoryAuditRepository,
        clock: Clock,
      ): InventorySettingsService =>
        new InventorySettingsService({ unitOfWork, actors, settings, audit, clock }),
      inject: [
        PostgresUnitOfWork,
        INVENTORY_ACTOR_REPOSITORY,
        INVENTORY_SETTINGS_REPOSITORY,
        INVENTORY_AUDIT_REPOSITORY,
        CLOCK,
      ],
    },
    {
      provide: STOCK_DOCUMENT_SERVICE,
      useFactory: (
        unitOfWork: PostgresUnitOfWork,
        actors: InventoryActorRepository,
        warehouses: WarehouseRepository,
        documents: InventoryDocumentRepository,
        balances: StockBalanceRepository,
        layers: StockLayerRepository,
        kardex: KardexRepository,
        outbox: OutboxRepository,
        stockFacts: StockFactsReader,
        audit: InventoryAuditRepository,
        settings: InventorySettingsRepository,
        clock: Clock,
      ): StockDocumentService =>
        new StockDocumentService({
          unitOfWork,
          actors,
          warehouses,
          documents,
          balances,
          layers,
          kardex,
          outbox,
          stockFacts,
          audit,
          settings,
          clock,
        }),
      inject: [
        PostgresUnitOfWork,
        INVENTORY_ACTOR_REPOSITORY,
        WAREHOUSE_REPOSITORY,
        INVENTORY_DOCUMENT_REPOSITORY,
        STOCK_BALANCE_REPOSITORY,
        STOCK_LAYER_REPOSITORY,
        KARDEX_REPOSITORY,
        OUTBOX_REPOSITORY,
        STOCK_FACTS_READER,
        INVENTORY_AUDIT_REPOSITORY,
        INVENTORY_SETTINGS_REPOSITORY,
        CLOCK,
      ],
    },
    {
      provide: STOCK_REVERSAL_SERVICE,
      useFactory: (
        unitOfWork: PostgresUnitOfWork,
        actors: InventoryActorRepository,
        warehouses: WarehouseRepository,
        documents: InventoryDocumentRepository,
        balances: StockBalanceRepository,
        layers: StockLayerRepository,
        kardex: KardexRepository,
        outbox: OutboxRepository,
        clock: Clock,
      ): StockReversalService =>
        new StockReversalService({
          unitOfWork,
          actors,
          warehouses,
          documents,
          balances,
          layers,
          kardex,
          outbox,
          clock,
        }),
      inject: [
        PostgresUnitOfWork,
        INVENTORY_ACTOR_REPOSITORY,
        WAREHOUSE_REPOSITORY,
        INVENTORY_DOCUMENT_REPOSITORY,
        STOCK_BALANCE_REPOSITORY,
        STOCK_LAYER_REPOSITORY,
        KARDEX_REPOSITORY,
        OUTBOX_REPOSITORY,
        CLOCK,
      ],
    },
    {
      provide: STOCK_READ_SERVICE,
      useFactory: (
        unitOfWork: PostgresUnitOfWork,
        actors: InventoryActorRepository,
        balances: StockBalanceRepository,
        kardex: KardexRepository,
        layers: StockLayerRepository,
      ): StockReadService => new StockReadService({ unitOfWork, actors, balances, kardex, layers }),
      inject: [
        PostgresUnitOfWork,
        INVENTORY_ACTOR_REPOSITORY,
        STOCK_BALANCE_REPOSITORY,
        KARDEX_REPOSITORY,
        STOCK_LAYER_REPOSITORY,
      ],
    },
  ],
  exports: [PRODUCT_STOCK_USAGE],
})
export class InventoryModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // The paths are relative to the global prefix and the version, which is what the
    // panel calls (S24).
    consumer
      .apply(InventoryNoStoreMiddleware)
      .forRoutes(
        'inventory/warehouses',
        'inventory/warehouses/:warehouseId',
        'inventory/warehouses/:warehouseId/default',
        'inventory/warehouses/:warehouseId/deactivate',
        'inventory/warehouses/:warehouseId/reactivate',
        'inventory/settings',
        'inventory/documents',
        'inventory/documents/:documentId',
        'inventory/documents/:documentId/reversal',
        'inventory/balances',
        'inventory/kardex',
        'inventory/layers',
      );
  }
}
