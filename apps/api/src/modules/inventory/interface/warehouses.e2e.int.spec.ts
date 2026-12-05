import {
  INVENTORY_ERROR_MESSAGES,
  INVENTORY_PATHS,
  inventoryWarehouseDefaultPath,
  inventoryWarehousePath,
  type WarehouseResponse,
} from '@mipyme-os/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CASHIER_PASSWORD,
  MANAGER_PASSWORD,
  MISSING_ID,
  WAREHOUSE_PASSWORD,
  bootInventoryHarness,
  errorOf,
  receiptBody,
  type InventoryHarness,
} from '../testing/inventory-harness.test-support';

/**
 * The warehouses of a business over real HTTP on a real PostgreSQL (S17), with the
 * limited application role the integration harness provisions.
 *
 * The rules the server decides are proven here: the first warehouse of a business is the
 * default one, the name is unique per branch ignoring case (two parallel creations are the
 * concurrency suite's job), `make-default` moves the flag in one transaction, the default
 * warehouse and one with stock cannot be deactivated, an inactive warehouse cannot become
 * the default, nothing is deleted, and every change leaves its audit row.
 *
 * Every rejection asserts the exact Spanish message and that the stored rows and the trail
 * did not change. One installation holds exactly one business, so "a warehouse of another
 * business" is an id that is not a row of the session's business: it answers the same
 * `404` as one that never existed.
 */
let h: InventoryHarness | undefined;

beforeEach(async () => {
  h = await bootInventoryHarness();
});

afterEach(async () => {
  await h?.close();
  h = undefined;
});

function harness(): InventoryHarness {
  if (h === undefined) {
    throw new Error('el arnés no está levantado');
  }
  return h;
}

function detailOf(
  response: Awaited<ReturnType<InventoryHarness['request']>>,
): WarehouseResponse['warehouse'] {
  return (response.body as WarehouseResponse).warehouse;
}

describe('creating warehouses (S17)', () => {
  it('makes the first warehouse of a business the default one and lists them', async () => {
    const { setupOwner, mainBranch, createWarehouse, request, counts } = harness();
    const owner = await setupOwner();
    const branchId = await mainBranch(owner);

    const first = await createWarehouse(owner, branchId, '  Central ');
    expect(first).toMatchObject({
      name: 'Central',
      branchId,
      isDefault: true,
      isActive: true,
    });

    const second = await createWarehouse(owner, branchId, 'Depósito');
    expect(second).toMatchObject({ name: 'Depósito', isDefault: false, isActive: true });

    const list = await request('GET', INVENTORY_PATHS.warehouses, { cookie: owner });
    expect(list.status).toBe(200);
    expect(list.headers.get('cache-control')).toBe('no-store');
    expect((list.body as { warehouses: { id: string }[] }).warehouses.map((w) => w.id)).toEqual([
      first.id,
      second.id,
    ]);

    const stored = await counts();
    expect(stored.warehouses).toBe(2);
    expect(stored.audit).toBe(2);
  });

  it('refuses a name taken in the branch ignoring case, changing nothing (409)', async () => {
    const { setupOwner, mainBranch, createWarehouse, request, counts } = harness();
    const owner = await setupOwner();
    const branchId = await mainBranch(owner);
    const existing = await createWarehouse(owner, branchId, 'Central');
    const before = await counts();

    const response = await request('POST', INVENTORY_PATHS.warehouses, {
      cookie: owner,
      body: { branchId, name: ' central ' },
    });

    expect(response.status).toBe(409);
    const error = errorOf(response);
    expect(error.code).toBe('CONFLICT');
    expect(error.message).toBe(INVENTORY_ERROR_MESSAGES.duplicateWarehouseName);
    expect(error.fieldErrors).toEqual([
      { field: 'name', message: INVENTORY_ERROR_MESSAGES.duplicateWarehouseName },
    ]);
    expect(await counts()).toEqual(before);
    // The stored name kept its spelling.
    const list = await request('GET', INVENTORY_PATHS.warehouses, { cookie: owner });
    expect((list.body as { warehouses: { name: string }[] }).warehouses[0]?.name).toBe(
      existing.name,
    );
  });

  it('allows the same name in another branch and refuses a branch of nobody (S17)', async () => {
    const { setupOwner, mainBranch, createBranch, createWarehouse, request } = harness();
    const owner = await setupOwner();
    const main = await mainBranch(owner);
    const other = await createBranch(owner, 'Sucursal');

    await createWarehouse(owner, main, 'Central');
    const second = await createWarehouse(owner, other, 'Central');
    expect(second.branchId).toBe(other);

    const missing = await request('POST', INVENTORY_PATHS.warehouses, {
      cookie: owner,
      body: { branchId: MISSING_ID, name: 'Depósito' },
    });
    expect(missing.status).toBe(404);
    expect(errorOf(missing).message).toBe(INVENTORY_ERROR_MESSAGES.unknownBranch);
  });

  it('refuses a body without a usable name (400)', async () => {
    const { setupOwner, mainBranch, request, counts } = harness();
    const owner = await setupOwner();
    const branchId = await mainBranch(owner);
    const before = await counts();

    const response = await request('POST', INVENTORY_PATHS.warehouses, {
      cookie: owner,
      body: { branchId, name: '   ' },
    });

    expect(response.status).toBe(400);
    // A rejected body carries its message in `details` and `fieldErrors`; the envelope's
    // own `message` stays the neutral one of the status.
    expect(errorOf(response).details).toEqual(['El nombre del almacén es obligatorio.']);
    expect(errorOf(response).fieldErrors).toEqual([
      { field: 'name', message: 'El nombre del almacén es obligatorio.' },
    ]);
    expect(await counts()).toEqual(before);
  });
});

describe('renaming a warehouse (S17)', () => {
  it('writes the new name with its audit row and refuses a taken one', async () => {
    const { setupOwner, mainBranch, createWarehouse, request, counts } = harness();
    const owner = await setupOwner();
    const branchId = await mainBranch(owner);
    const first = await createWarehouse(owner, branchId, 'Central');
    await createWarehouse(owner, branchId, 'Depósito');
    const before = await counts();

    const renamed = await request('PATCH', inventoryWarehousePath(first.id), {
      cookie: owner,
      body: { name: 'Central CUP' },
    });
    expect(renamed.status).toBe(200);
    expect(detailOf(renamed)).toMatchObject({ id: first.id, name: 'Central CUP', isDefault: true });
    expect((await counts()).audit).toBe(before.audit + 1);

    const taken = await request('PATCH', inventoryWarehousePath(first.id), {
      cookie: owner,
      body: { name: 'depósito' },
    });
    expect(taken.status).toBe(409);
    expect(errorOf(taken).message).toBe(INVENTORY_ERROR_MESSAGES.duplicateWarehouseName);
    const after = await counts();
    expect(after.warehouses).toBe(before.warehouses);
    expect(after.audit).toBe(before.audit + 1);
  });

  it('answers 404 for a warehouse that is not a row of the business', async () => {
    const { setupOwner, request } = harness();
    const owner = await setupOwner();

    for (const id of [MISSING_ID, 'no-es-un-uuid']) {
      const response = await request('PATCH', inventoryWarehousePath(id), {
        cookie: owner,
        body: { name: 'Central' },
      });
      expect(response.status, id).toBe(404);
      expect(errorOf(response).message).toBe(INVENTORY_ERROR_MESSAGES.unknownWarehouse);
    }
  });
});

describe('moving the default flag (S17)', () => {
  it('moves it in one transaction and records which warehouse lost it', async () => {
    const { setupOwner, mainBranch, createWarehouse, request } = harness();
    const owner = await setupOwner();
    const branchId = await mainBranch(owner);
    const first = await createWarehouse(owner, branchId, 'Central');
    const second = await createWarehouse(owner, branchId, 'Depósito');

    const moved = await request('POST', inventoryWarehouseDefaultPath(second.id), {
      cookie: owner,
    });
    expect(moved.status).toBe(200);
    expect(detailOf(moved)).toMatchObject({ id: second.id, isDefault: true });

    const list = await request('GET', INVENTORY_PATHS.warehouses, { cookie: owner });
    const warehouses = (list.body as { warehouses: { id: string; isDefault: boolean }[] })
      .warehouses;
    expect(warehouses.filter((warehouse) => warehouse.isDefault)).toEqual([
      { ...warehouses.find((warehouse) => warehouse.id === second.id) },
    ]);
    expect(warehouses.find((warehouse) => warehouse.id === first.id)?.isDefault).toBe(false);
  });

  it('refuses an inactive warehouse and writes nothing (409)', async () => {
    const { setupOwner, mainBranch, createWarehouse, request, counts } = harness();
    const owner = await setupOwner();
    const branchId = await mainBranch(owner);
    await createWarehouse(owner, branchId, 'Central');
    const second = await createWarehouse(owner, branchId, 'Depósito');
    const deactivated = await request('POST', inventoryWarehousePath(second.id, 'deactivate'), {
      cookie: owner,
    });
    expect(deactivated.status).toBe(200);
    const before = await counts();

    const response = await request('POST', inventoryWarehouseDefaultPath(second.id), {
      cookie: owner,
    });
    expect(response.status).toBe(409);
    expect(errorOf(response).message).toBe(
      INVENTORY_ERROR_MESSAGES.inactiveWarehouseCannotBeDefault,
    );
    expect(await counts()).toEqual(before);
  });
});

describe('deactivating a warehouse (S17)', () => {
  it('refuses the default one and refuses one that holds stock', async () => {
    const {
      setupOwner,
      mainBranch,
      createWarehouse,
      request,
      counts,
      createUnit,
      createProduct,
      postDocument,
    } = harness();
    const owner = await setupOwner();
    const branchId = await mainBranch(owner);
    const first = await createWarehouse(owner, branchId, 'Central');
    const second = await createWarehouse(owner, branchId, 'Depósito');
    const beforeDefault = await counts();

    const defaultIt = await request('POST', inventoryWarehousePath(first.id, 'deactivate'), {
      cookie: owner,
    });
    expect(defaultIt.status).toBe(409);
    expect(errorOf(defaultIt).message).toBe(
      INVENTORY_ERROR_MESSAGES.defaultWarehouseCannotBeDeactivated,
    );
    expect(await counts()).toEqual(beforeDefault);

    const unit = await createUnit(owner, 'Unidad', 'u');
    const product = await createProduct(owner, {
      sku: 'CAM-001',
      name: 'Camisa',
      baseUnitId: unit,
    });
    const posted = await postDocument(
      owner,
      receiptBody(second.id, [
        { productId: product.id, variantId: null, quantity: '2', unitCost: '10', currency: 'CUP' },
      ]),
    );
    expect(posted.status).toBe(201);
    const before = await counts();

    const withStock = await request('POST', inventoryWarehousePath(second.id, 'deactivate'), {
      cookie: owner,
    });
    expect(withStock.status).toBe(409);
    expect(errorOf(withStock).message).toBe(INVENTORY_ERROR_MESSAGES.warehouseHasStock);
    expect(await counts()).toEqual(before);
  });

  it('deactivates an empty warehouse, reactivates it and never deletes it', async () => {
    const { setupOwner, mainBranch, createWarehouse, request, counts } = harness();
    const owner = await setupOwner();
    const branchId = await mainBranch(owner);
    await createWarehouse(owner, branchId, 'Central');
    const second = await createWarehouse(owner, branchId, 'Depósito');
    const before = await counts();

    const off = await request('POST', inventoryWarehousePath(second.id, 'deactivate'), {
      cookie: owner,
    });
    expect(off.status).toBe(200);
    expect(detailOf(off)).toMatchObject({ id: second.id, isActive: false, isDefault: false });

    // Repeating the state writes nothing.
    const again = await request('POST', inventoryWarehousePath(second.id, 'deactivate'), {
      cookie: owner,
    });
    expect(again.status).toBe(200);
    expect((await counts()).audit).toBe(before.audit + 1);

    const on = await request('POST', inventoryWarehousePath(second.id, 'reactivate'), {
      cookie: owner,
    });
    expect(on.status).toBe(200);
    expect(detailOf(on).isActive).toBe(true);
    // Nothing was deleted: the row is the same one.
    expect((await counts()).warehouses).toBe(before.warehouses);
  });
});

describe('who may touch a warehouse (S24)', () => {
  it('answers 401 without a session on every route', async () => {
    for (const [method, path] of [
      ['GET', INVENTORY_PATHS.warehouses],
      ['POST', INVENTORY_PATHS.warehouses],
      ['PATCH', inventoryWarehousePath(MISSING_ID)],
      ['POST', inventoryWarehouseDefaultPath(MISSING_ID)],
      ['POST', inventoryWarehousePath(MISSING_ID, 'deactivate')],
      ['POST', inventoryWarehousePath(MISSING_ID, 'reactivate')],
    ] as const) {
      const response = await harness().request(method, path, method === 'GET' ? {} : { body: {} });
      expect(response.status, `${method} ${path}`).toBe(401);
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
  });

  it('lets a cashier read and refuses it the writes, with nothing changed (403)', async () => {
    const { setupOwner, mainBranch, createWarehouse, createUser, request, counts } = harness();
    const owner = await setupOwner();
    const branchId = await mainBranch(owner);
    await createWarehouse(owner, branchId, 'Central');
    const cashier = await createUser(owner, 'cajera', 'cashier', CASHIER_PASSWORD);
    const before = await counts();

    expect((await request('GET', INVENTORY_PATHS.warehouses, { cookie: cashier })).status).toBe(
      200,
    );
    const writes = [
      ['POST', INVENTORY_PATHS.warehouses, { branchId, name: 'Depósito' }],
      ['POST', inventoryWarehouseDefaultPath(MISSING_ID), undefined],
      ['POST', inventoryWarehousePath(MISSING_ID, 'deactivate'), undefined],
    ] as const;
    for (const [method, path, body] of writes) {
      const response = await request(method, path, {
        cookie: cashier,
        ...(body === undefined ? {} : { body }),
      });
      expect(response.status, `${method} ${path}`).toBe(403);
      expect(errorOf(response).message).toBe(INVENTORY_ERROR_MESSAGES.forbidden);
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
    expect(await counts()).toEqual(before);
  });

  it('lets the admin and the warehouse role write (S24)', async () => {
    const { setupOwner, mainBranch, createUser, request } = harness();
    const owner = await setupOwner();
    const branchId = await mainBranch(owner);
    const admin = await createUser(owner, 'gerente', 'admin', MANAGER_PASSWORD);
    const warehouseRole = await createUser(owner, 'almacen', 'warehouse', WAREHOUSE_PASSWORD);

    for (const [cookie, name] of [
      [admin, 'Administración'],
      [warehouseRole, 'Almacén'],
    ] as const) {
      const response = await request('POST', INVENTORY_PATHS.warehouses, {
        cookie,
        body: { branchId, name },
      });
      expect(response.status).toBe(201);
    }
  });

  it('refuses an admin the setting write and lets the owner do it (S23)', async () => {
    const { setupOwner, createUser, request, counts } = harness();
    const owner = await setupOwner();
    const admin = await createUser(owner, 'gerente', 'admin', MANAGER_PASSWORD);
    const cashier = await createUser(owner, 'cajera', 'cashier', CASHIER_PASSWORD);
    const before = await counts();

    for (const cookie of [admin, cashier]) {
      const refused = await request('PUT', INVENTORY_PATHS.settings, {
        cookie,
        body: { allowNegativeStock: true },
      });
      expect(refused.status).toBe(403);
      expect(errorOf(refused).message).toBe(INVENTORY_ERROR_MESSAGES.forbidden);
    }
    expect(await counts()).toEqual(before);

    const changed = await request('PUT', INVENTORY_PATHS.settings, {
      cookie: owner,
      body: { allowNegativeStock: true },
    });
    expect(changed.status).toBe(200);
    expect((changed.body as { settings: { allowNegativeStock: boolean } }).settings).toEqual({
      allowNegativeStock: true,
    });

    for (const cookie of [admin, cashier]) {
      const read = await request('GET', INVENTORY_PATHS.settings, { cookie });
      expect(read.status).toBe(200);
      expect((read.body as { settings: { allowNegativeStock: boolean } }).settings).toEqual({
        allowNegativeStock: true,
      });
    }
  });
});
