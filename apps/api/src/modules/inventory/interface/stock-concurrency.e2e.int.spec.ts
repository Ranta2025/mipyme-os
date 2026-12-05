import {
  INVENTORY_ERROR_MESSAGES,
  inventoryDocumentPath,
  type StockDocumentResponse,
} from '@mipyme-os/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MANAGER_PASSWORD,
  WAREHOUSE_PASSWORD,
  bootInventoryHarness,
  documentOf,
  errorOf,
  exitBody,
  exitLine,
  line,
  receiptBody,
  type InventoryHarness,
} from '../testing/inventory-harness.test-support';

/**
 * The exit and reversal rules PostgreSQL decides under concurrency (S19, S20, S21, S23).
 *
 * Every movement locks the actor row, the counter, then the balance rows in the fixed
 * order of `lock-order.ts` and only then the layers of each key, so:
 *
 * 1. N parallel exits over limited stock never make the balance negative while negative
 *    stock is off: the successful exits consume exactly the stock and the rest answer the
 *    `409` of the contract; the sum of the layers' remainders is the balance;
 * 2. with the setting on they all succeed and the `uncovered` rows account for exactly the
 *    shortfall, still with the balance as the sum of the kardex rows;
 * 3. opposite-order multi-line requests over the same two keys do not deadlock (no `5xx`);
 * 4. FIFO under concurrency never consumes the same layer quantity twice: each layer
 *    consumes at most what it received and its remainder never goes below zero;
 * 5. parallel reversals of one document leave exactly one winner.
 *
 * At least three sessions take part on purpose: with one user the actor row alone would
 * serialise the postings and the balance lock would never be exercised (S20).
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
  const unit = await h.createUnit(owner, 'Unidad', 'u');
  const admin = await h.createUser(owner, 'gerente', 'admin', MANAGER_PASSWORD);
  const almacen = await h.createUser(owner, 'almacen', 'warehouse', WAREHOUSE_PASSWORD);
  return { h, owner, warehouse, unit, cookies: [owner, admin, almacen] };
}

/** Gives two layers an explicit order, so FIFO never depends on the clock of the run. */
async function orderLayersByCost(h: InventoryHarness): Promise<void> {
  await h.target.query(
    `update inventory_layer set received_at = '2026-01-01T00:00:00Z' where unit_cost = 10`,
  );
  await h.target.query(
    `update inventory_layer set received_at = '2026-01-02T00:00:00Z' where unit_cost = 12`,
  );
}

async function exitOnce(
  h: InventoryHarness,
  cookie: string,
  warehouseId: string,
  productId: string,
  quantity = '1',
) {
  return await h.postDocument(cookie, exitBody(warehouseId, [exitLine(productId, quantity)]));
}

describe('concurrent exits over limited stock (S20)', () => {
  it('never makes the balance negative and consumes exactly the stock', async () => {
    const { h, owner, warehouse, unit, cookies } = await seed();
    const product = await h.createProduct(owner, {
      sku: 'CAM-001',
      name: 'Camisa',
      baseUnitId: unit,
    });
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '5', '10')])),
    );

    const responses = await Promise.all(
      Array.from(
        { length: 9 },
        async (_, index) =>
          await exitOnce(h, cookies[index % cookies.length] as string, warehouse.id, product.id),
      ),
    );

    const successes = responses.filter((response) => response.status === 201);
    const refused = responses.filter((response) => response.status === 409);
    expect(successes).toHaveLength(5);
    expect(refused).toHaveLength(4);
    for (const response of refused) {
      expect(errorOf(response).message).toBe(INVENTORY_ERROR_MESSAGES.insufficientStock);
    }
    for (const response of successes) {
      documentOf(response);
    }

    const stored = await h.target.query<{
      balance: string;
      layers_remaining: string;
      kardex_sum: string;
      consumed: string;
      uncovered: number;
    }>(
      `select (select quantity from inventory_stock_balance) as balance,
              (select coalesce(sum(quantity_remaining), 0) from inventory_layer) as layers_remaining,
              (select coalesce(sum(quantity), 0) from inventory_kardex) as kardex_sum,
              (select coalesce(-sum(quantity), 0) from inventory_kardex where quantity < 0) as consumed,
              (select count(*)::int from inventory_kardex where uncovered) as uncovered`,
    );
    const row = stored.rows[0];
    expect(row?.balance).toBe('0.0000');
    expect(row?.layers_remaining).toBe('0.0000');
    // S18: the balance is the sum of the kardex rows; five units left the warehouse.
    expect(row?.kardex_sum).toBe('0.0000');
    expect(row?.consumed).toBe('5.0000');
    expect(row?.uncovered).toBe(0);
  }, 90_000);

  it('accounts the shortfall in uncovered rows when negative stock is on (S23)', async () => {
    const { h, owner, warehouse, unit, cookies } = await seed();
    await h.setNegativeStock(owner, true);
    const product = await h.createProduct(owner, {
      sku: 'CAM-001',
      name: 'Camisa',
      baseUnitId: unit,
    });
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '2', '10')])),
    );

    const responses = await Promise.all(
      Array.from(
        { length: 9 },
        async (_, index) =>
          await exitOnce(h, cookies[index % cookies.length] as string, warehouse.id, product.id),
      ),
    );

    for (const response of responses) {
      expect(response.status).toBe(201);
      documentOf(response);
    }

    const stored = await h.target.query<{
      balance: string;
      kardex_sum: string;
      covered: string;
      uncovered: string;
      uncovered_rows: number;
    }>(
      `select (select quantity from inventory_stock_balance) as balance,
              (select coalesce(sum(quantity), 0) from inventory_kardex) as kardex_sum,
              (select coalesce(-sum(quantity), 0) from inventory_kardex where not uncovered and quantity < 0) as covered,
              (select coalesce(-sum(quantity), 0) from inventory_kardex where uncovered and quantity < 0) as uncovered,
              (select count(*)::int from inventory_kardex where uncovered) as uncovered_rows`,
    );
    const row = stored.rows[0];
    // Two units were covered by the layer and seven are the shortfall.
    expect(row?.covered).toBe('2.0000');
    expect(row?.uncovered).toBe('7.0000');
    expect(row?.uncovered_rows).toBe(7);
    expect(row?.balance).toBe('-7.0000');
    expect(row?.kardex_sum).toBe('-7.0000');
  }, 90_000);

  it('does not deadlock when two requests name the same keys in opposite order', async () => {
    const { h, owner, warehouse, unit, cookies } = await seed();
    const first = await h.createProduct(owner, { sku: 'A-001', name: 'A', baseUnitId: unit });
    const second = await h.createProduct(owner, { sku: 'B-001', name: 'B', baseUnitId: unit });
    documentOf(await h.postDocument(owner, receiptBody(warehouse.id, [line(first.id, '5', '10')])));
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(second.id, '5', '10')])),
    );

    const responses = await Promise.all([
      h.postDocument(
        cookies[0] as string,
        exitBody(warehouse.id, [exitLine(first.id, '3'), exitLine(second.id, '3')]),
      ),
      h.postDocument(
        cookies[1] as string,
        exitBody(warehouse.id, [exitLine(second.id, '3'), exitLine(first.id, '3')]),
      ),
    ]);

    for (const response of responses) {
      // A deadlock would surface as a 500; the contract accepts 201 and 409 only.
      expect(response.status).toBeLessThan(500);
      expect([201, 409]).toContain(response.status);
    }
    expect(responses.filter((response) => response.status === 201)).toHaveLength(1);
    const failed = responses.find((response) => response.status === 409);
    expect(failed && errorOf(failed).message).toBe(INVENTORY_ERROR_MESSAGES.insufficientStock);

    const balances = await h.target.query<{ quantity: string }>(
      `select quantity from inventory_stock_balance order by product_id`,
    );
    for (const balance of balances.rows) {
      expect(Number(balance.quantity)).toBeGreaterThanOrEqual(0);
    }
  }, 90_000);

  it('never consumes the same layer quantity twice (S19, S20)', async () => {
    const { h, owner, warehouse, unit, cookies } = await seed();
    const product = await h.createProduct(owner, {
      sku: 'CAM-001',
      name: 'Camisa',
      baseUnitId: unit,
    });
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '5', '10')])),
    );
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '5', '12')])),
    );
    await orderLayersByCost(h);

    const responses = await Promise.all(
      Array.from(
        { length: 12 },
        async (_, index) =>
          await exitOnce(h, cookies[index % cookies.length] as string, warehouse.id, product.id),
      ),
    );
    expect(responses.filter((response) => response.status === 201)).toHaveLength(10);
    expect(responses.filter((response) => response.status === 409)).toHaveLength(2);

    const layers = await h.target.query<{
      unit_cost: string;
      quantity_received: string;
      quantity_remaining: string;
      consumed: string;
    }>(
      `select l.unit_cost, l.quantity_received, l.quantity_remaining,
              (select coalesce(-sum(k.quantity), 0) from inventory_kardex k
                where k.layer_id = l.id and k.quantity < 0) as consumed
         from inventory_layer l order by l.unit_cost`,
    );
    expect(layers.rows.map((row) => row.quantity_remaining)).toEqual(['0.0000', '0.0000']);
    for (const layer of layers.rows) {
      // Never more than it received, and never a negative remainder.
      expect(Number(layer.consumed)).toBeLessThanOrEqual(Number(layer.quantity_received));
      expect(Number(layer.quantity_remaining)).toBeGreaterThanOrEqual(0);
    }
    // The oldest layer was consumed first and exactly once.
    expect(layers.rows[0]).toMatchObject({
      unit_cost: '10.00000000',
      consumed: '5.0000',
      quantity_remaining: '0.0000',
    });
  }, 90_000);
});

describe('concurrent reversals of one document (S21)', () => {
  it('leaves exactly one winner and the rest answer 409', async () => {
    const { h, owner, warehouse, unit, cookies } = await seed();
    const product = await h.createProduct(owner, {
      sku: 'CAM-001',
      name: 'Camisa',
      baseUnitId: unit,
    });
    const receipt = documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '5', '10')])),
    );

    const responses = await Promise.all(
      Array.from(
        { length: 4 },
        async (_, index) =>
          await h.postReversal(
            cookies[index % cookies.length] as string,
            receipt.id,
            'Llegó dañado',
          ),
      ),
    );

    const winners = responses.filter((response) => response.status === 201);
    const refused = responses.filter((response) => response.status === 409);
    expect(winners).toHaveLength(1);
    expect(refused).toHaveLength(3);
    for (const response of refused) {
      expect(errorOf(response).message).toBe(INVENTORY_ERROR_MESSAGES.documentAlreadyReversed);
    }
    documentOf(winners[0] as (typeof responses)[number]);

    const stored = await h.target.query<{ documents: number; counter: number }>(
      `select (select count(*)::int from inventory_document where type = 'reversal') as documents,
              (select last_number from inventory_document_counter where type = 'reversal') as counter`,
    );
    expect(stored.rows[0]).toEqual({ documents: 1, counter: 1 });

    // The reversal is where a client can find it: reading the original still answers and
    // the reversal row is the only one that references it.
    const read = await h.request('GET', inventoryDocumentPath(receipt.id), { cookie: owner });
    expect(read.status).toBe(200);
    expect((read.body as StockDocumentResponse).document).toMatchObject({
      type: 'receipt',
      reversesDocumentId: null,
    });
    const rows = await h.target.query<{ reverse: string | null }>(
      `select reverses_document_id::text as reverse from inventory_document where type = 'reversal'`,
    );
    expect(rows.rows[0]?.reverse).toBe(receipt.id);
  }, 90_000);
});

/**
 * The layers of one document are what a reversal locks, and the exit and the reversal of a
 * multi-line receipt lock the same rows of two stock keys. This is the case the one layer
 * lock order of S20 exists for: key by key (warehouse, product, variant) and oldest first
 * inside the key, for the by-key, by-document and by-ids reads alike. Two writers that
 * took two layers of that document in opposite directions would make PostgreSQL abort one
 * with `40P01`, which the API would answer as a `500`, and the movement would be lost.
 *
 * Each round posts two receipts of the same two keys, so every key holds two layers and the
 * exit can consume the layer the reversal wants back whichever of them gets there first:
 * the exit takes the oldest layer and the reversal of that older receipt needs its layers
 * whole.
 *
 * The two requests use two different manager sessions on purpose (the `owner` and the
 * `admin` user of the seed): the same actor row would serialise them and the layer locks
 * would never be exercised together.
 */
describe('a reversal racing an exit over the same layers (S20, S21)', () => {
  it('never answers a 5xx and keeps the balances equal to the kardex', async () => {
    const { h, owner, warehouse, unit, cookies } = await seed();
    const first = await h.createProduct(owner, { sku: 'A-001', name: 'A', baseUnitId: unit });
    const second = await h.createProduct(owner, { sku: 'B-001', name: 'B', baseUnitId: unit });
    const reversalSession = cookies[1] as string;
    const exitSession = cookies[2] as string;

    for (let round = 0; round < 20; round += 1) {
      // Two layers per key: `older` is the document this round reverses, and the exit
      // consumes its layers while the reversal wants them back.
      const older = documentOf(
        await h.postDocument(
          owner,
          receiptBody(warehouse.id, [line(first.id, '5', '10'), line(second.id, '5', '10')]),
        ),
      );
      documentOf(
        await h.postDocument(
          owner,
          receiptBody(warehouse.id, [line(first.id, '5', '12'), line(second.id, '5', '12')]),
        ),
      );

      const [reversal, exit] = await Promise.all([
        h.postReversal(reversalSession, older.id, 'Se capturó dos veces'),
        h.postDocument(
          exitSession,
          exitBody(warehouse.id, [exitLine(first.id, '2'), exitLine(second.id, '2')]),
        ),
      ]);

      // A deadlock would surface as a 500 (and lose the movement): the contract only has
      // 201 for a posting and 409 for the legitimate refusal of the loser of the race.
      expect([reversal.status, exit.status].filter((status) => status >= 500)).toEqual([]);
      expect([201, 409]).toContain(reversal.status);
      expect([201, 409]).toContain(exit.status);
      if (reversal.status === 409) {
        expect(errorOf(reversal).message).toBe(INVENTORY_ERROR_MESSAGES.reversalLayersConsumed);
      }
      if (exit.status === 409) {
        expect(errorOf(exit).message).toBe(INVENTORY_ERROR_MESSAGES.insufficientStock);
      }

      // S18: after every round the balance is the sum of the kardex rows of its key and no
      // layer went out of its own range.
      const stored = await h.target.query<{ mismatched: number; out_of_range: number }>(
        `select (select count(*)::int from inventory_stock_balance b
                   where b.quantity <> coalesce((select sum(k.quantity) from inventory_kardex k
                     where k.business_id = b.business_id
                       and k.warehouse_id = b.warehouse_id
                       and k.product_id = b.product_id
                       and k.variant_id is not distinct from b.variant_id), 0)) as mismatched,
                (select count(*)::int from inventory_layer
                   where quantity_remaining < 0 or quantity_remaining > quantity_received) as out_of_range`,
      );
      expect({ round, ...stored.rows[0] }).toEqual({ round, mismatched: 0, out_of_range: 0 });
    }
  }, 180_000);
});
