import {
  INVENTORY_PATHS,
  inventoryBalancesPath,
  inventoryKardexPath,
  inventoryLayersPath,
  type KardexListResponse,
  type StockBalanceListResponse,
  type StockLayerListResponse,
} from '@mipyme-os/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CASHIER_PASSWORD,
  MANAGER_PASSWORD,
  MISSING_ID,
  WAREHOUSE_PASSWORD,
  bootInventoryHarness,
  documentOf,
  errorOf,
  line,
  receiptBody,
  type InventoryHarness,
} from '../testing/inventory-harness.test-support';
import { INVENTORY_QUERY_MESSAGES } from './inventory.dto';

/**
 * The stock reads of S18 and S19 over real HTTP on a real PostgreSQL.
 *
 * Balances come one row per stock key with the exact decimal the column holds, filtered and
 * bounded; the kardex comes newest first with its opaque cursor, filtered by the stock key
 * or by one document; the layers come oldest first and only with something left. Every role
 * reads them, a missing session answers 401, and an unreadable cursor is a 400 — not an
 * empty page that would look like the end of the list.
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

async function seed() {
  const h = harness();
  const owner = await h.setupOwner();
  const branchId = await h.mainBranch(owner);
  const warehouse = await h.createWarehouse(owner, branchId, 'Central');
  const second = await h.createWarehouse(owner, branchId, 'Depósito');
  const unit = await h.createUnit(owner, 'Unidad', 'u');
  const product = await h.createProduct(owner, {
    sku: 'CAM-001',
    name: 'Camisa',
    baseUnitId: unit,
  });
  const byWeight = await h.createProduct(owner, {
    sku: 'ARROZ-001',
    name: 'Arroz',
    baseUnitId: unit,
    soldByWeight: true,
  });
  return { h, owner, warehouse, second, unit, product, byWeight };
}

describe('the balances (S18)', () => {
  it('returns one row per stock key with the exact quantity, filtered and bounded', async () => {
    const { h, owner, warehouse, second, product, byWeight } = await seed();
    for (const [warehouseId, productId, quantity, cost] of [
      [warehouse.id, product.id, '5', '10.5'],
      [warehouse.id, byWeight.id, '1.25', '3'],
      [second.id, product.id, '2', '11'],
    ] as const) {
      expect(
        documentOf(
          await h.postDocument(owner, receiptBody(warehouseId, [line(productId, quantity, cost)])),
        ).number,
      ).toBeGreaterThan(0);
    }

    const all = await h.request('GET', inventoryBalancesPath(), { cookie: owner });
    expect(all.status).toBe(200);
    expect(all.headers.get('cache-control')).toBe('no-store');
    const balances = (all.body as StockBalanceListResponse).balances;
    expect(balances).toHaveLength(3);
    expect(balances.map((balance) => balance.quantity).sort()).toEqual(['1.25', '2', '5']);

    const ofProduct = await h.request('GET', inventoryBalancesPath({ productId: product.id }), {
      cookie: owner,
    });
    const productBalances = (ofProduct.body as StockBalanceListResponse).balances;
    expect(productBalances).toHaveLength(2);
    expect(productBalances.map((balance) => balance.warehouseId).sort()).toEqual(
      [warehouse.id, second.id].sort(),
    );
    expect(productBalances[0]).toMatchObject({ productId: product.id, variantId: null });
    expect(productBalances[0]?.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/u);

    const single = await h.request(
      'GET',
      inventoryBalancesPath({ productId: product.id, warehouseId: warehouse.id }),
      { cookie: owner },
    );
    const [only] = (single.body as StockBalanceListResponse).balances;
    expect(only).toMatchObject({
      warehouseId: warehouse.id,
      productId: product.id,
      variantId: null,
      quantity: '5',
    });
    expect(typeof only?.updatedAt).toBe('string');

    const bounded = await h.request('GET', `${INVENTORY_PATHS.balances}?limit=1`, {
      cookie: owner,
    });
    expect((bounded.body as StockBalanceListResponse).balances).toHaveLength(1);
  });

  it('refuses a filter that cannot be an id and answers an empty page for a missing one', async () => {
    const { h, owner } = await seed();
    const invalid = await h.request('GET', `${INVENTORY_PATHS.balances}?productId=nope`, {
      cookie: owner,
    });
    expect(invalid.status).toBe(400);
    expect(errorOf(invalid).details).toEqual(['Revisa los datos del formulario.']);

    const missing = await h.request('GET', inventoryBalancesPath({ productId: MISSING_ID }), {
      cookie: owner,
    });
    expect(missing.status).toBe(200);
    expect((missing.body as StockBalanceListResponse).balances).toEqual([]);
  });
});

describe('the kardex (S18)', () => {
  it('returns the rows newest first with the fields of the contract', async () => {
    const { h, owner, warehouse, product } = await seed();
    const first = documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '1', '10')])),
    );
    const second = documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '2', '12.5')])),
    );

    const page = (await h.kardex(owner, { limit: 10 })) as KardexListResponse;
    expect(page.entries).toHaveLength(2);
    expect(page.entries.map((entry) => entry.documentId)).toEqual([second.id, first.id]);
    expect(page.entries[0]).toMatchObject({
      warehouseId: warehouse.id,
      productId: product.id,
      variantId: null,
      documentType: 'receipt',
      lineNumber: 1,
      quantity: '2',
      unitCost: '12.5',
      currency: 'CUP',
      uncovered: false,
    });
    expect(typeof page.entries[0]?.actorUserId).toBe('string');
    expect(typeof page.entries[0]?.occurredAt).toBe('string');
    expect(page.entries[0]?.layerId).toBeTruthy();
    expect(page.nextCursor).toBeNull();

    const ofDocument = (await h.kardex(owner, { documentId: first.id })) as KardexListResponse;
    expect(ofDocument.entries.map((entry) => entry.documentId)).toEqual([first.id]);
  });

  it('pages with the opaque cursor and refuses an unreadable one (400)', async () => {
    const { h, owner, warehouse, product } = await seed();
    for (const quantity of ['1', '2', '3']) {
      documentOf(
        await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, quantity)])),
      );
    }

    const firstPage = (await h.kardex(owner, { limit: 2 })) as KardexListResponse;
    expect(firstPage.entries).toHaveLength(2);
    expect(firstPage.nextCursor).toBeTruthy();

    const secondPage = (await h.kardex(owner, {
      limit: 2,
      cursor: firstPage.nextCursor ?? undefined,
    })) as KardexListResponse;
    expect(secondPage.entries).toHaveLength(1);
    expect(secondPage.nextCursor).toBeNull();
    // No row is repeated between the two pages.
    const ids = [...firstPage.entries, ...secondPage.entries].map((entry) => entry.id);
    expect(new Set(ids).size).toBe(3);

    const invalid = await h.request('GET', `${INVENTORY_PATHS.kardex}?cursor=not-a-cursor`, {
      cookie: owner,
    });
    expect(invalid.status).toBe(400);
    expect(errorOf(invalid).details).toEqual([INVENTORY_QUERY_MESSAGES.cursorInvalid]);
  });

  it('answers 401 without a session', async () => {
    const response = await harness().request('GET', inventoryKardexPath());
    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});

describe('the layers (S19)', () => {
  it('returns them oldest first, with something left, and leaves the empty ones out', async () => {
    const { h, owner, warehouse, product } = await seed();
    const older = documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '2', '10')])),
    );
    // Two postings of the same key are two layers with their own cost.
    const newer = documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '3', '12')])),
    );

    const response = await h.request(
      'GET',
      inventoryLayersPath({ productId: product.id, warehouseId: warehouse.id }),
      { cookie: owner },
    );
    expect(response.status).toBe(200);
    const layers = (response.body as StockLayerListResponse).layers;
    expect(layers.map((layer) => layer.documentId)).toEqual([older.id, newer.id]);
    expect(layers.map((layer) => layer.unitCost)).toEqual(['10', '12']);
    expect(layers.map((layer) => layer.quantityRemaining)).toEqual(['2', '3']);
    expect(layers[0]).toMatchObject({ quantityReceived: '2', currency: 'CUP' });
    expect(typeof layers[0]?.receivedAt).toBe('string');

    // A layer at zero stays in the table for history and leaves the FIFO read (T18 will
    // consume, so this suite only proves what a receipt left).
    const remaining = await h.target.query<{ remaining: number }>(
      `select count(*)::int as remaining from inventory_layer where quantity_remaining > 0`,
    );
    expect(remaining.rows[0]?.remaining).toBe(2);
  });
});

describe('who may read the stock (S24)', () => {
  it('lets the manager roles read the balances', async () => {
    const { h, owner, warehouse, product } = await seed();
    documentOf(await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '1')])));
    const admin = await h.createUser(owner, 'gerente', 'admin', MANAGER_PASSWORD);
    const warehouseRole = await h.createUser(owner, 'almacen', 'warehouse', WAREHOUSE_PASSWORD);

    for (const cookie of [admin, warehouseRole]) {
      const response = await h.request('GET', inventoryBalancesPath(), { cookie });
      expect(response.status).toBe(200);
      expect((response.body as StockBalanceListResponse).balances).toHaveLength(1);
    }
  });

  it('lets the cashier read the three lists', async () => {
    const { h, owner, warehouse, product } = await seed();
    documentOf(await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '1')])));
    const cashier = await h.createUser(owner, 'cajera', 'cashier', CASHIER_PASSWORD);

    for (const path of [
      inventoryBalancesPath(),
      inventoryKardexPath(),
      inventoryLayersPath({ productId: product.id }),
    ]) {
      const response = await h.request('GET', path, { cookie: cashier });
      expect(response.status, path).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
  });
});
