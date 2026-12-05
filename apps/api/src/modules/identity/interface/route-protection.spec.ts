import { PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PUBLIC_ROUTE_KEY } from '../../../platform/http/public-route';
import { createApplication } from '../../../bootstrap';
import { testConfig } from '../../../platform/testing/app-harness.test-support';
import { PERMISSION_ROUTE_KEY, type RouteDeclaration } from './permission-route';

/**
 * Closed-by-default over every route the API registers (S12).
 *
 * The guard refuses a private route that declares nothing, so the only way an
 * endpoint can be reachable is `@Public()` or `@AnySignedIn()`/
 * `@RequirePermission(...)`. This test walks the controllers the container
 * actually registered — not a hand-written list — and fails for a route that
 * declares none of them. It also pins the complete set of public routes: adding
 * a route to it is a decision, not an accident, and every user-management route
 * must ask for the capability the S11 table names.
 *
 * No database is needed: only the container and the metadata are read.
 */

interface RouteInfo {
  readonly controller: string;
  readonly handler: string;
  readonly path: string;
  readonly isPublic: boolean;
  readonly declaration: RouteDeclaration | undefined;
}

let close: (() => Promise<void>) | undefined;
let routes: readonly RouteInfo[] = [];

function metadata<T>(key: string, handler: object, controller: object): T | undefined {
  const own = Reflect.getMetadata(key, handler) as T | undefined;
  return own ?? (Reflect.getMetadata(key, controller) as T | undefined);
}

beforeAll(async () => {
  const handle = await createApplication(
    testConfig({ databaseUrl: 'postgres://mipyme:mipyme@127.0.0.1:1/mipyme' }),
  );
  close = async () => await handle.app.close();

  const modules = handle.app.get(ModulesContainer, { strict: false });
  const found: RouteInfo[] = [];
  for (const module of modules.values()) {
    for (const wrapper of module.controllers.values()) {
      const instance = wrapper.instance as object | null;
      if (instance === null) {
        continue;
      }
      const controller = wrapper.metatype;
      if (controller === null) {
        continue;
      }
      const prototype = Object.getPrototypeOf(instance) as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(prototype)) {
        if (name === 'constructor') {
          continue;
        }
        const handler = prototype[name];
        if (typeof handler !== 'function') {
          continue;
        }
        if (Reflect.getMetadata(PATH_METADATA, handler) === undefined) {
          continue;
        }
        found.push({
          controller: controller.name,
          handler: name,
          path: String(Reflect.getMetadata(PATH_METADATA, handler)),
          isPublic: metadata<boolean>(PUBLIC_ROUTE_KEY, handler, controller) === true,
          declaration: metadata<RouteDeclaration>(PERMISSION_ROUTE_KEY, handler, controller),
        });
      }
    }
  }
  routes = found;
}, 30_000);

afterAll(async () => {
  await close?.();
});

describe('every registered route declares how it is protected (S12)', () => {
  it('registers routes at all, so the walk cannot pass vacuously', () => {
    expect(routes.length).toBeGreaterThanOrEqual(9);
    expect(routes.map((route) => `${route.controller}.${route.handler}`)).toEqual(
      expect.arrayContaining([
        'UsersController.list',
        'UsersController.create',
        'UsersController.update',
        'UsersController.deactivate',
        'UsersController.reactivate',
        'UsersController.resetPassword',
        'SessionController.changePassword',
        'BranchesController.list',
        'BranchesController.create',
        'BranchesController.update',
        'BranchesController.deactivate',
        'BranchesController.reactivate',
        'AuditController.list',
        'BackupsController.read',
        'CategoriesController.list',
        'CategoriesController.create',
        'UnitsController.list',
        'UnitsController.addConversion',
        'ProductsController.list',
        'ProductsController.addBarcode',
        'BarcodesController.lookup',
        'ProductVariantsController.list',
        'ProductVariantsController.create',
        'VariantsController.get',
        'VariantsController.update',
        'VariantsController.deactivate',
        'VariantsController.reactivate',
        'ProductComboController.get',
        'ProductComboController.replace',
        'PriceListsController.list',
        'PriceListsController.create',
        'PriceListsController.get',
        'PriceListsController.rename',
        'PriceListsController.makeDefault',
        'PriceListsController.deactivate',
        'PriceListsController.reactivate',
        'PricesController.list',
        'PricesController.resolve',
        'PricesController.get',
        'PricesController.set',
        'PricesController.end',
        'WarehousesController.list',
        'WarehousesController.create',
        'WarehousesController.rename',
        'WarehousesController.makeDefault',
        'WarehousesController.deactivate',
        'WarehousesController.reactivate',
        'InventorySettingsController.get',
        'InventorySettingsController.update',
        'StockDocumentsController.list',
        'StockDocumentsController.post',
        'StockDocumentsController.get',
        'StockReadsController.balances',
        'StockReadsController.kardex',
        'StockReadsController.layers',
      ]),
    );
  });

  it('leaves no route without a public mark or a permission declaration', () => {
    const undeclared = routes
      .filter((route) => !route.isPublic && route.declaration === undefined)
      .map((route) => `${route.controller}.${route.handler}`);

    expect(undeclared).toEqual([]);
  });

  it('keeps the public surface to health, setup status, setup and login', () => {
    const publicRoutes = routes
      .filter((route) => route.isPublic)
      .map((route) => `${route.controller}.${route.handler}`)
      .sort();

    expect(publicRoutes).toEqual([
      'HealthController.getHealth',
      'SessionController.login',
      'SetupController.setup',
      'SetupController.status',
    ]);
  });

  it('asks the S11 capability on every private route, branches and audit included', () => {
    const byRoute = new Map(routes.map((route) => [`${route.controller}.${route.handler}`, route]));
    const expected: Readonly<Record<string, RouteDeclaration>> = {
      'UsersController.list': { kind: 'permission', permission: 'viewUserList' },
      'UsersController.create': { kind: 'permission', permission: 'manageBasicUsers' },
      'UsersController.update': { kind: 'permission', permission: 'manageBasicUsers' },
      'UsersController.deactivate': { kind: 'permission', permission: 'manageBasicUsers' },
      'UsersController.reactivate': { kind: 'permission', permission: 'manageBasicUsers' },
      'UsersController.resetPassword': { kind: 'permission', permission: 'manageBasicUsers' },
      'BranchesController.list': { kind: 'permission', permission: 'viewBranchList' },
      'BranchesController.create': { kind: 'permission', permission: 'manageBranches' },
      'BranchesController.update': { kind: 'permission', permission: 'manageBranches' },
      'BranchesController.deactivate': { kind: 'permission', permission: 'manageBranches' },
      'BranchesController.reactivate': { kind: 'permission', permission: 'manageBranches' },
      'AuditController.list': { kind: 'permission', permission: 'viewAudit' },
      'BackupsController.read': { kind: 'permission', permission: 'viewBackups' },
      'CategoriesController.list': { kind: 'permission', permission: 'viewCatalog' },
      'CategoriesController.create': { kind: 'permission', permission: 'manageCatalog' },
      'CategoriesController.update': { kind: 'permission', permission: 'manageCatalog' },
      'CategoriesController.deactivate': { kind: 'permission', permission: 'manageCatalog' },
      'CategoriesController.reactivate': { kind: 'permission', permission: 'manageCatalog' },
      'UnitsController.list': { kind: 'permission', permission: 'viewCatalog' },
      'UnitsController.create': { kind: 'permission', permission: 'manageCatalog' },
      'UnitsController.update': { kind: 'permission', permission: 'manageCatalog' },
      'UnitsController.deactivate': { kind: 'permission', permission: 'manageCatalog' },
      'UnitsController.reactivate': { kind: 'permission', permission: 'manageCatalog' },
      'UnitsController.listConversions': { kind: 'permission', permission: 'viewCatalog' },
      'UnitsController.addConversion': { kind: 'permission', permission: 'manageCatalog' },
      'UnitsController.updateConversion': { kind: 'permission', permission: 'manageCatalog' },
      'ProductsController.list': { kind: 'permission', permission: 'viewCatalog' },
      'ProductsController.create': { kind: 'permission', permission: 'manageCatalog' },
      'ProductsController.get': { kind: 'permission', permission: 'viewCatalog' },
      'ProductsController.update': { kind: 'permission', permission: 'manageCatalog' },
      'ProductsController.deactivate': { kind: 'permission', permission: 'manageCatalog' },
      'ProductsController.reactivate': { kind: 'permission', permission: 'manageCatalog' },
      'ProductsController.listBarcodes': { kind: 'permission', permission: 'viewCatalog' },
      'ProductsController.addBarcode': { kind: 'permission', permission: 'manageCatalog' },
      'BarcodesController.lookup': { kind: 'permission', permission: 'viewCatalog' },
      'BarcodesController.get': { kind: 'permission', permission: 'viewCatalog' },
      'BarcodesController.deactivate': { kind: 'permission', permission: 'manageCatalog' },
      'ProductVariantsController.list': { kind: 'permission', permission: 'viewCatalog' },
      'ProductVariantsController.create': { kind: 'permission', permission: 'manageCatalog' },
      'VariantsController.get': { kind: 'permission', permission: 'viewCatalog' },
      'VariantsController.update': { kind: 'permission', permission: 'manageCatalog' },
      'VariantsController.deactivate': { kind: 'permission', permission: 'manageCatalog' },
      'VariantsController.reactivate': { kind: 'permission', permission: 'manageCatalog' },
      'ProductComboController.get': { kind: 'permission', permission: 'viewCatalog' },
      'ProductComboController.replace': { kind: 'permission', permission: 'manageCatalog' },
      // S39: reading a list or a price is `viewCatalog`; every price write is
      // `managePrices`, which only the owner carries.
      'PriceListsController.list': { kind: 'permission', permission: 'viewCatalog' },
      'PriceListsController.get': { kind: 'permission', permission: 'viewCatalog' },
      'PriceListsController.create': { kind: 'permission', permission: 'managePrices' },
      'PriceListsController.rename': { kind: 'permission', permission: 'managePrices' },
      'PriceListsController.makeDefault': { kind: 'permission', permission: 'managePrices' },
      'PriceListsController.deactivate': { kind: 'permission', permission: 'managePrices' },
      'PriceListsController.reactivate': { kind: 'permission', permission: 'managePrices' },
      'PricesController.list': { kind: 'permission', permission: 'viewCatalog' },
      'PricesController.resolve': { kind: 'permission', permission: 'viewCatalog' },
      'PricesController.get': { kind: 'permission', permission: 'viewCatalog' },
      'PricesController.set': { kind: 'permission', permission: 'managePrices' },
      'PricesController.end': { kind: 'permission', permission: 'managePrices' },
      // S24: reading the stock is `viewInventory`, the warehouses and the documents are
      // `manageInventory`, and the negative-stock setting is `manageInventorySettings`.
      'WarehousesController.list': { kind: 'permission', permission: 'viewInventory' },
      'WarehousesController.create': { kind: 'permission', permission: 'manageInventory' },
      'WarehousesController.rename': { kind: 'permission', permission: 'manageInventory' },
      'WarehousesController.makeDefault': { kind: 'permission', permission: 'manageInventory' },
      'WarehousesController.deactivate': { kind: 'permission', permission: 'manageInventory' },
      'WarehousesController.reactivate': { kind: 'permission', permission: 'manageInventory' },
      'InventorySettingsController.get': { kind: 'permission', permission: 'viewInventory' },
      'InventorySettingsController.update': {
        kind: 'permission',
        permission: 'manageInventorySettings',
      },
      'StockDocumentsController.list': { kind: 'permission', permission: 'viewInventory' },
      'StockDocumentsController.post': { kind: 'permission', permission: 'manageInventory' },
      'StockDocumentsController.get': { kind: 'permission', permission: 'viewInventory' },
      // S21, S24: correcting a document is a write of the block.
      'StockDocumentsController.reverse': { kind: 'permission', permission: 'manageInventory' },
      'StockReadsController.balances': { kind: 'permission', permission: 'viewInventory' },
      'StockReadsController.kardex': { kind: 'permission', permission: 'viewInventory' },
      'StockReadsController.layers': { kind: 'permission', permission: 'viewInventory' },
      'SessionController.changePassword': { kind: 'any-signed-in' },
      'SessionController.logout': { kind: 'any-signed-in' },
      'SessionController.session': { kind: 'any-signed-in' },
    };

    for (const [route, declaration] of Object.entries(expected)) {
      expect(byRoute.get(route)?.declaration, route).toEqual(declaration);
    }
  });

  it('names the user actions on the paths of the contract', () => {
    const userPaths = routes
      .filter((route) => route.controller === 'UsersController')
      .map((route) => route.path)
      .sort();

    expect(userPaths).toEqual(
      ['/', '/', ':userId', ':userId/deactivate', ':userId/password', ':userId/reactivate'].sort(),
    );
  });

  it('names the branch actions and the audit read on the paths of the contract (S37, S40)', () => {
    const branchPaths = routes
      .filter((route) => route.controller === 'BranchesController')
      .map((route) => route.path)
      .sort();
    expect(branchPaths).toEqual(
      ['/', '/', ':branchId', ':branchId/deactivate', ':branchId/reactivate'].sort(),
    );

    const auditPaths = routes
      .filter((route) => route.controller === 'AuditController')
      .map((route) => route.path);
    expect(auditPaths).toEqual(['/']);
  });

  it('names the catalog actions on the paths of the contract (S8-S11)', () => {
    const byController = (controller: string): readonly string[] =>
      routes
        .filter((route) => route.controller === controller)
        .map((route) => route.path)
        .sort();

    expect(byController('CategoriesController')).toEqual(
      ['/', '/', ':categoryId', ':categoryId/deactivate', ':categoryId/reactivate'].sort(),
    );
    expect(byController('UnitsController')).toEqual(
      [
        '/',
        '/',
        ':unitId',
        ':unitId/deactivate',
        ':unitId/reactivate',
        ':unitId/conversions',
        ':unitId/conversions',
        ':unitId/conversions/:conversionId',
      ].sort(),
    );
    expect(byController('ProductsController')).toEqual(
      [
        '/',
        '/',
        ':productId',
        ':productId',
        ':productId/deactivate',
        ':productId/reactivate',
        ':productId/barcodes',
        ':productId/barcodes',
      ].sort(),
    );
    expect(byController('BarcodesController')).toEqual(
      ['lookup', ':barcodeId', ':barcodeId/deactivate'].sort(),
    );
    // S30: the variants of a product live under it; one variant is addressed by
    // its own id because it cannot move to another product.
    expect(byController('ProductVariantsController')).toEqual(['/', '/'].sort());
    expect(byController('VariantsController')).toEqual(
      [':variantId', ':variantId', ':variantId/deactivate', ':variantId/reactivate'].sort(),
    );
    // S32: the component list of a combo is read and replaced as one thing, under
    // its product.
    expect(byController('ProductComboController')).toEqual(['/', '/'].sort());
    // S35: the lists and the action that moves the default flag.
    expect(byController('PriceListsController')).toEqual(
      [
        '/',
        '/',
        ':priceListId',
        ':priceListId',
        ':priceListId/default',
        ':priceListId/deactivate',
        ':priceListId/reactivate',
      ].sort(),
    );
    // S36, S38: `resolve` is a static route the API declares before `:priceId`.
    expect(byController('PricesController')).toEqual(
      ['/', 'resolve', ':priceId', '/', ':priceId/end'].sort(),
    );
  });

  it('leaves no catalog route public and gives each one of the catalog capabilities (S12, S39)', () => {
    const catalogRoutes = routes.filter((route) =>
      [
        'CategoriesController',
        'UnitsController',
        'ProductsController',
        'BarcodesController',
        'ProductVariantsController',
        'VariantsController',
        'ProductComboController',
        'PriceListsController',
        'PricesController',
      ].includes(route.controller),
    );

    expect(catalogRoutes.length).toBeGreaterThanOrEqual(42);
    for (const route of catalogRoutes) {
      expect(route.isPublic, `${route.controller}.${route.handler}`).toBe(false);
      expect(
        route.declaration?.kind === 'permission' &&
          ['viewCatalog', 'manageCatalog', 'managePrices'].includes(route.declaration.permission),
        `${route.controller}.${route.handler}`,
      ).toBe(true);
    }
  });

  it('names the inventory actions on the paths of the contract (S17, S21, S18)', () => {
    const byController = (controller: string): readonly string[] =>
      routes
        .filter((route) => route.controller === controller)
        .map((route) => route.path)
        .sort();

    expect(byController('WarehousesController')).toEqual(
      [
        '/',
        '/',
        ':warehouseId',
        ':warehouseId/default',
        ':warehouseId/deactivate',
        ':warehouseId/reactivate',
      ].sort(),
    );
    expect(byController('InventorySettingsController')).toEqual(['/', '/'].sort());
    // S21: `:documentId` is a static-free path, so the detail is the only one under it
    // and the reversal is its own action path.
    expect(byController('StockDocumentsController')).toEqual(
      ['/', '/', ':documentId', ':documentId/reversal'].sort(),
    );
    expect(byController('StockReadsController')).toEqual(['balances', 'kardex', 'layers'].sort());
  });

  it('leaves no inventory route public and gives each one of the inventory capabilities (S24)', () => {
    const inventoryRoutes = routes.filter((route) =>
      [
        'WarehousesController',
        'InventorySettingsController',
        'StockDocumentsController',
        'StockReadsController',
      ].includes(route.controller),
    );

    expect(inventoryRoutes.length).toBeGreaterThanOrEqual(15);
    for (const route of inventoryRoutes) {
      expect(route.isPublic, `${route.controller}.${route.handler}`).toBe(false);
      expect(
        route.declaration?.kind === 'permission' &&
          ['viewInventory', 'manageInventory', 'manageInventorySettings'].includes(
            route.declaration.permission,
          ),
        `${route.controller}.${route.handler}`,
      ).toBe(true);
    }
  });

  it('names the backup status read on the path of the contract (S51)', () => {
    const backupPaths = routes
      .filter((route) => route.controller === 'BackupsController')
      .map((route) => route.path);
    expect(backupPaths).toEqual(['status']);
  });
});
