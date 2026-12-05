import {
  INVENTORY_ERROR_MESSAGES,
  INVENTORY_PATHS,
  INVENTORY_VALIDATION_MESSAGES,
  type KardexListResponse,
  type StockBalanceListResponse,
  type StockLayerListResponse,
} from '@mipyme-os/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CASHIER_PASSWORD,
  MISSING_ID,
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
 * Posting the exit documents over real HTTP on real PostgreSQL (S19, S20, S21, S23).
 *
 * An exit consumes the layers of its key oldest first, writes one kardex row per consumed
 * layer with that layer's cost, moves the balance and answers what it cost per currency.
 * The negative-stock setting is read under the balance locks: when it is off the exit is
 * refused with the contract's sentence and nothing at all is stored, and when it is on the
 * part no layer covered becomes one `uncovered` row valued at the most recent layer of the
 * key, or at CUP and zero when the key never had one.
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
  const product = await h.createProduct(owner, {
    sku: 'CAM-001',
    name: 'Camisa',
    baseUnitId: unit,
  });
  return { h, owner, branchId, warehouse, unit, product };
}

/** Gives two layers an explicit order, so the FIFO test does not depend on the clock. */
async function orderLayersByCost(h: InventoryHarness): Promise<void> {
  await h.target.query(
    `update inventory_layer set received_at = '2026-01-01T00:00:00Z' where unit_cost = 10`,
  );
  await h.target.query(
    `update inventory_layer set received_at = '2026-01-02T00:00:00Z' where unit_cost = 12`,
  );
}

describe('posting an exit (S19, S21)', () => {
  it('consumes the layers oldest first and keeps the cost per currency', async () => {
    const { h, owner, warehouse, product } = await seed();

    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '5', '10')])),
    );
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '5', '12')])),
    );
    await orderLayersByCost(h);
    const before = await h.counts();

    const response = await h.postDocument(
      owner,
      exitBody(warehouse.id, [exitLine(product.id, '8')]),
    );

    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const document = documentOf(response);
    expect(document).toMatchObject({
      type: 'issue',
      number: 1,
      reason: 'Salida a producción',
      status: 'posted',
      reversesDocumentId: null,
      lineCount: 1,
      lines: [
        { lineNumber: 1, productId: product.id, quantity: '8', unitCost: null, currency: null },
      ],
      // 5 at 10 plus 3 at 12, in CUP and never as one total across currencies.
      costs: [{ currency: 'CUP', amount: '86' }],
    });

    const after = await h.counts();
    expect(after.documents).toBe(before.documents + 1);
    expect(after.lines).toBe(before.lines + 1);
    expect(after.layers).toBe(before.layers);
    expect(after.kardex).toBe(before.kardex + 2);
    expect(after.outbox).toBe(before.outbox + 1);

    const layers = await h.target.query<{ unit_cost: string; quantity_remaining: string }>(
      `select unit_cost, quantity_remaining from inventory_layer order by received_at`,
    );
    expect(layers.rows).toEqual([
      { unit_cost: '10.00000000', quantity_remaining: '0.0000' },
      { unit_cost: '12.00000000', quantity_remaining: '2.0000' },
    ]);

    const rows = await h.target.query<{
      quantity: string;
      unit_cost: string;
      currency: string;
      layer_id: string | null;
      uncovered: boolean;
      line_number: number;
    }>(
      `select quantity, unit_cost, currency, layer_id, uncovered, line_number
         from inventory_kardex where document_id = $1 order by unit_cost`,
      [document.id],
    );
    expect(
      rows.rows.map((row) => [row.quantity, row.unit_cost, row.currency, row.uncovered]),
    ).toEqual([
      ['-5.0000', '10.00000000', 'CUP', false],
      ['-3.0000', '12.00000000', 'CUP', false],
    ]);
    expect(rows.rows.every((row) => row.layer_id !== null && row.line_number === 1)).toBe(true);

    const balance = await h.request(
      'GET',
      `${INVENTORY_PATHS.balances}?warehouseId=${warehouse.id}&productId=${product.id}`,
      { cookie: owner },
    );
    expect((balance.body as StockBalanceListResponse).balances).toMatchObject([{ quantity: '2' }]);

    const kardex = (await h.kardex(owner, { documentId: document.id })) as KardexListResponse;
    expect(kardex.entries.map((entry) => entry.quantity).sort()).toEqual(['-3', '-5']);

    // Reading the document answers the same cost the posting did: both compute it from
    // the kardex rows of the document, per currency.
    const read = await h.request('GET', `${INVENTORY_PATHS.documents}/${document.id}`, {
      cookie: owner,
    });
    expect(read.status).toBe(200);
    expect((read.body as { document: { costs: unknown } }).document.costs).toEqual(document.costs);
  });

  it('reports the cost of an exit per currency and never adds two of them (S19)', async () => {
    const { h, owner, warehouse, product } = await seed();
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '2', '10', 'CUP')])),
    );
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '2', '5', 'USD')])),
    );
    await orderLayersByCost(h);

    const document = documentOf(
      await h.postDocument(owner, exitBody(warehouse.id, [exitLine(product.id, '3')])),
    );

    expect(document.costs).toEqual([
      { currency: 'CUP', amount: '20' },
      { currency: 'USD', amount: '5' },
    ]);
    const currencies = await h.target.query<{ currency: string; total: string }>(
      `select currency, sum(-quantity) as total from inventory_kardex
        where document_id = $1 group by currency order by currency`,
      [document.id],
    );
    expect(currencies.rows).toEqual([
      { currency: 'CUP', total: '2.0000' },
      { currency: 'USD', total: '1.0000' },
    ]);
  });

  it('posts an adjustment_out without a reason and refuses a cost on an exit (400)', async () => {
    const { h, owner, warehouse, product } = await seed();
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '2', '10')])),
    );

    const adjustment = await h.postDocument(
      owner,
      exitBody(warehouse.id, [exitLine(product.id, '1')], 'adjustment_out', null),
    );
    expect(adjustment.status).toBe(201);
    expect(documentOf(adjustment).type).toBe('adjustment_out');

    const withCost = await h.postDocument(
      owner,
      exitBody(warehouse.id, [line(product.id, '1', '3')]),
    );
    expect(withCost.status).toBe(400);
    // A rejected body keeps the neutral envelope message and carries the sentence in
    // `details` and next to its field, like every 400 of the API.
    expect(errorOf(withCost).details).toEqual([INVENTORY_ERROR_MESSAGES.costNotAllowed]);
    expect(errorOf(withCost).fieldErrors).toEqual([
      { field: 'unitCost', message: INVENTORY_ERROR_MESSAGES.costNotAllowed },
    ]);
  });

  it('refuses a manual exit without a reason, changing nothing (S21)', async () => {
    const { h, owner, warehouse, product } = await seed();
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '2', '10')])),
    );
    const before = await h.counts();

    const response = await h.postDocument(
      owner,
      exitBody(warehouse.id, [exitLine(product.id, '1')], 'issue', ' '),
    );

    expect(response.status).toBe(400);
    expect(errorOf(response).details).toEqual([
      INVENTORY_VALIDATION_MESSAGES.documentReasonRequired,
    ]);
    expect(errorOf(response).fieldErrors).toEqual([
      { field: 'reason', message: INVENTORY_VALIDATION_MESSAGES.documentReasonRequired },
    ]);
    expect(await h.counts()).toEqual(before);
  });

  it('answers an unknown warehouse with 404 and a cashier with 403, changing nothing', async () => {
    const { h, owner, warehouse, product } = await seed();
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '2', '10')])),
    );
    const cashier = await h.createUser(owner, 'cajera', 'cashier', CASHIER_PASSWORD);
    const before = await h.counts();

    const unknown = await h.postDocument(owner, exitBody(MISSING_ID, [exitLine(product.id, '1')]));
    expect(unknown.status).toBe(404);
    expect(errorOf(unknown).message).toBe(INVENTORY_ERROR_MESSAGES.unknownWarehouse);

    const refused = await h.postDocument(
      cashier,
      exitBody(warehouse.id, [exitLine(product.id, '1')]),
    );
    expect(refused.status).toBe(403);
    expect(errorOf(refused).message).toBe(INVENTORY_ERROR_MESSAGES.forbidden);
    expect(refused.headers.get('cache-control')).toBe('no-store');

    expect(await h.counts()).toEqual(before);
  });
});

describe('insufficient stock and the negative-stock path (S20, S23)', () => {
  it('refuses an exit beyond the balance with 409 and writes nothing', async () => {
    const { h, owner, warehouse, product } = await seed();
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '5', '10')])),
    );
    const before = await h.counts();

    const response = await h.postDocument(
      owner,
      exitBody(warehouse.id, [exitLine(product.id, '6')]),
    );

    expect(response.status).toBe(409);
    expect(errorOf(response).message).toBe(INVENTORY_ERROR_MESSAGES.insufficientStock);
    expect(errorOf(response).fieldErrors).toEqual([
      { field: 'quantity', message: INVENTORY_ERROR_MESSAGES.insufficientStock },
    ]);
    // Not even the counter of the type moved, and no layer was touched.
    expect(await h.counts()).toEqual(before);
    const layers = await h.target.query<{ quantity_remaining: string }>(
      `select quantity_remaining from inventory_layer`,
    );
    expect(layers.rows).toEqual([{ quantity_remaining: '5.0000' }]);
    const layerList = await h.request('GET', `${INVENTORY_PATHS.layers}?productId=${product.id}`, {
      cookie: owner,
    });
    expect((layerList.body as StockLayerListResponse).layers).toMatchObject([
      { quantityRemaining: '5' },
    ]);
  });

  it('records the uncovered part at the most recent layer cost when negative stock is on (S23)', async () => {
    const { h, owner, warehouse, product } = await seed();
    await h.setNegativeStock(owner, true);
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '5', '10')])),
    );
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '2', '12', 'USD')])),
    );
    await orderLayersByCost(h);

    const response = await h.postDocument(
      owner,
      exitBody(warehouse.id, [exitLine(product.id, '9')]),
    );

    expect(response.status).toBe(201);
    const document = documentOf(response);
    const rows = await h.target.query<{
      quantity: string;
      unit_cost: string;
      currency: string;
      layer_id: string | null;
      uncovered: boolean;
    }>(
      `select quantity, unit_cost, currency, layer_id, uncovered
         from inventory_kardex where document_id = $1 order by uncovered, unit_cost`,
      [document.id],
    );
    expect(
      rows.rows.map((row) => [row.quantity, row.unit_cost, row.currency, row.uncovered]),
    ).toEqual([
      ['-5.0000', '10.00000000', 'CUP', false],
      ['-2.0000', '12.00000000', 'USD', false],
      ['-2.0000', '12.00000000', 'USD', true],
    ]);
    expect(rows.rows[2]?.layer_id).toBeNull();

    const balance = await h.target.query<{ quantity: string }>(
      `select quantity from inventory_stock_balance`,
    );
    expect(balance.rows[0]?.quantity).toBe('-2.0000');
    // The layers stop at zero: the uncovered part belongs to no layer (S23).
    const layers = await h.target.query<{ quantity_remaining: string }>(
      `select quantity_remaining from inventory_layer order by received_at`,
    );
    expect(layers.rows.map((row) => row.quantity_remaining)).toEqual(['0.0000', '0.0000']);
    expect(document.costs).toEqual([
      { currency: 'CUP', amount: '50' },
      { currency: 'USD', amount: '48' },
    ]);
  });

  it('values the uncovered part at CUP and zero when the key never had a layer (S23)', async () => {
    const { h, owner, warehouse, product } = await seed();
    await h.setNegativeStock(owner, true);

    const response = await h.postDocument(
      owner,
      exitBody(warehouse.id, [exitLine(product.id, '3')]),
    );

    expect(response.status).toBe(201);
    const document = documentOf(response);
    const rows = await h.target.query<{
      quantity: string;
      unit_cost: string;
      currency: string;
      layer_id: string | null;
      uncovered: boolean;
    }>(
      `select quantity, unit_cost, currency, layer_id, uncovered
         from inventory_kardex where document_id = $1`,
      [document.id],
    );
    expect(rows.rows).toEqual([
      {
        quantity: '-3.0000',
        unit_cost: '0.00000000',
        currency: 'CUP',
        layer_id: null,
        uncovered: true,
      },
    ]);
    expect(document.costs).toEqual([{ currency: 'CUP', amount: '0' }]);
    const balance = await h.target.query<{ quantity: string }>(
      `select quantity from inventory_stock_balance`,
    );
    expect(balance.rows[0]?.quantity).toBe('-3.0000');
  });

  it('goes back to refusing once the owner turns negative stock off again (S23)', async () => {
    const { h, owner, warehouse, product } = await seed();
    await h.setNegativeStock(owner, true);
    await h.setNegativeStock(owner, false);

    const response = await h.postDocument(
      owner,
      exitBody(warehouse.id, [exitLine(product.id, '1')]),
    );
    expect(response.status).toBe(409);
    expect(errorOf(response).message).toBe(INVENTORY_ERROR_MESSAGES.insufficientStock);
  });
});
