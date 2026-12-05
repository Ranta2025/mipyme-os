import {
  INVENTORY_ERROR_MESSAGES,
  INVENTORY_PATHS,
  inventoryWarehouseDefaultPath,
  type StockBalanceListResponse,
  type WarehouseResponse,
} from '@mipyme-os/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MANAGER_PASSWORD,
  WAREHOUSE_PASSWORD,
  bootInventoryHarness,
  documentOf,
  errorOf,
  line,
  receiptBody,
  type InventoryHarness,
} from '../testing/inventory-harness.test-support';

/**
 * The inventory rules the database decides under concurrency (S17, S20, S21).
 *
 * Three races that would corrupt the block if the rule lived in the use case instead of
 * in a lock or an index:
 *
 * 1. **N parallel receipts of one stock key** from two different users: each posting locks
 *    its actor row, then the counter of its type, then the balance row in the fixed order
 *    of `lock-order.ts`. The balance is the last writer's sum plus its own quantity, so the
 *    final quantity is the sum of all of them, every layer is stored, and the document
 *    numbers are `1..N` with no repeat.
 * 2. **two parallel `make-default`**: both lock every warehouse row of the business in `id`
 *    ascending order, so the second one waits, reads the flag the first wrote and moves it
 *    once. Exactly one warehouse is the default afterwards.
 * 3. **two parallel creations of the same warehouse name**: the unique index of the branch
 *    answers `23505` to the loser, which is the `409` of the contract. One row, one winner.
 *
 * The two users of case 1 are on purpose: with one user the actor row alone would serialise
 * the postings, and the balance lock would never be exercised.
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

describe('parallel receipts of one stock key (S20)', () => {
  it('never loses an update: every layer is stored and the balance is the sum', async () => {
    const h = harness();
    const owner = await h.setupOwner();
    const branchId = await h.mainBranch(owner);
    const warehouse = await h.createWarehouse(owner, branchId, 'Central');
    const unit = await h.createUnit(owner, 'Unidad', 'u');
    const product = await h.createProduct(owner, {
      sku: 'CAM-001',
      name: 'Camisa',
      baseUnitId: unit,
    });
    const admin = await h.createUser(owner, 'gerente', 'admin', MANAGER_PASSWORD);
    const warehouseRole = await h.createUser(owner, 'almacen', 'warehouse', WAREHOUSE_PASSWORD);
    const cookies = [owner, admin, warehouseRole];

    const responses = await Promise.all(
      Array.from(
        { length: 9 },
        async (_, index) =>
          await h.postDocument(
            cookies[index % cookies.length] as string,
            receiptBody(warehouse.id, [line(product.id, '1', String(10 + index))]),
          ),
      ),
    );

    for (const response of responses) {
      expect(response.status).toBe(201);
      documentOf(response);
    }

    const balance = await h.request(
      'GET',
      `${INVENTORY_PATHS.balances}?productId=${product.id}&warehouseId=${warehouse.id}`,
      { cookie: owner },
    );
    const balances = (balance.body as StockBalanceListResponse).balances;
    expect(balances).toHaveLength(1);
    expect(balances[0]?.quantity).toBe('9');

    const stored = await h.target.query<{ layers: number; kardex: number; numbers: number[] }>(
      `select (select count(*)::int from inventory_layer) as layers,
              (select count(*)::int from inventory_kardex) as kardex,
              (select array_agg(number order by number) from inventory_document) as numbers`,
    );
    expect(stored.rows[0]?.layers).toBe(9);
    expect(stored.rows[0]?.kardex).toBe(9);
    // Sequential per business and type: nine receipts are numbered 1 to 9, once each.
    expect(stored.rows[0]?.numbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);

    const counter = await h.target.query<{ last_number: number }>(
      `select last_number from inventory_document_counter where type = 'receipt'`,
    );
    expect(counter.rows[0]?.last_number).toBe(9);
  }, 60_000);
});

describe('parallel make-default (S17)', () => {
  it('leaves exactly one default warehouse', async () => {
    const h = harness();
    const owner = await h.setupOwner();
    const branchId = await h.mainBranch(owner);
    const first = await h.createWarehouse(owner, branchId, 'Central');
    const second = await h.createWarehouse(owner, branchId, 'Depósito');
    const third = await h.createWarehouse(owner, branchId, 'Sucursal');

    const responses = await Promise.all([
      h.request('POST', inventoryWarehouseDefaultPath(second.id), { cookie: owner }),
      h.request('POST', inventoryWarehouseDefaultPath(third.id), { cookie: owner }),
    ]);
    for (const response of responses) {
      expect(response.status).toBe(200);
      expect((response.body as WarehouseResponse).warehouse.isDefault).toBe(true);
    }

    const defaults = await h.target.query<{ id: string }>(
      `select id from inventory_warehouse where is_default`,
    );
    expect(defaults.rows).toHaveLength(1);
    expect([second.id, third.id]).toContain(defaults.rows[0]?.id);
    const list = await h.warehouses(owner);
    expect(list.filter((warehouse) => warehouse.isDefault)).toHaveLength(1);
    expect(list.find((warehouse) => warehouse.id === first.id)?.isDefault).toBe(false);
  }, 30_000);
});

describe('parallel warehouse creation with one name (S17)', () => {
  it('leaves one winner and one 409 of the contract', async () => {
    const h = harness();
    const owner = await h.setupOwner();
    const branchId = await h.mainBranch(owner);

    const responses = await Promise.all([
      h.request('POST', INVENTORY_PATHS.warehouses, {
        cookie: owner,
        body: { branchId, name: 'Central' },
      }),
      h.request('POST', INVENTORY_PATHS.warehouses, {
        cookie: owner,
        body: { branchId, name: ' central ' },
      }),
    ]);

    const statuses = responses.map((response) => response.status).sort();
    expect(statuses).toEqual([201, 409]);
    const loser = responses.find((response) => response.status === 409);
    expect(loser && errorOf(loser).message).toBe(INVENTORY_ERROR_MESSAGES.duplicateWarehouseName);

    const stored = await h.target.query<{ warehouses: number }>(
      `select count(*)::int as warehouses from inventory_warehouse`,
    );
    expect(stored.rows[0]?.warehouses).toBe(1);
  }, 30_000);
});
