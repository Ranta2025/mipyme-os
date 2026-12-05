import {
  INVENTORY_ERROR_MESSAGES,
  INVENTORY_PATHS,
  INVENTORY_VALIDATION_MESSAGES,
  inventoryDocumentPath,
  type StockBalanceListResponse,
  type StockDocumentResponse,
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
 * Reversing a posted document over real HTTP (S21, S19, S23).
 *
 * The inverse is a `reversal` document that references the original, carries its own
 * number and mirrors its lines: reversing an entry consumes the layers the entry created
 * (and is refused once a later exit took part of one), reversing an exit puts back exactly
 * what each kardex row took, layer by layer, and the uncovered part comes back to the
 * balance only. A document is corrected once, a reversal is never reversed, and every
 * refusal leaves the stored state untouched.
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

async function balanceOf(
  h: InventoryHarness,
  owner: string,
  warehouseId: string,
  productId: string,
): Promise<string | undefined> {
  const response = await h.request(
    'GET',
    `${INVENTORY_PATHS.balances}?warehouseId=${warehouseId}&productId=${productId}`,
    { cookie: owner },
  );
  return (response.body as StockBalanceListResponse).balances[0]?.quantity;
}

describe('reversing a receipt (S21)', () => {
  it('posts the inverse document, empties its layers and leaves the original untouched', async () => {
    const { h, owner, warehouse, product } = await seed();
    const receipt = documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '5', '10')])),
    );
    const before = await h.counts();

    const response = await h.postReversal(owner, receipt.id, 'Llegó dañado');

    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const reversal = documentOf(response);
    expect(reversal).toMatchObject({
      type: 'reversal',
      number: 1,
      warehouseId: warehouse.id,
      reason: 'Llegó dañado',
      status: 'posted',
      reversesDocumentId: receipt.id,
      lineCount: 1,
      lines: [
        { lineNumber: 1, productId: product.id, quantity: '5', unitCost: '10', currency: 'CUP' },
      ],
      costs: [{ currency: 'CUP', amount: '50' }],
    });

    const after = await h.counts();
    expect(after.documents).toBe(before.documents + 1);
    expect(after.lines).toBe(before.lines + 1);
    expect(after.layers).toBe(before.layers);
    expect(after.kardex).toBe(before.kardex + 1);
    expect(after.outbox).toBe(before.outbox + 1);

    const layers = await h.target.query<{ quantity_remaining: string }>(
      `select quantity_remaining from inventory_layer`,
    );
    expect(layers.rows).toEqual([{ quantity_remaining: '0.0000' }]);
    expect(await balanceOf(h, owner, warehouse.id, product.id)).toBe('0');

    const rows = await h.target.query<{ quantity: string; uncovered: boolean }>(
      `select quantity, uncovered from inventory_kardex where document_id = $1`,
      [reversal.id],
    );
    expect(rows.rows).toEqual([{ quantity: '-5.0000', uncovered: false }]);

    // The original is still there and still points to nothing.
    const original = await h.request('GET', inventoryDocumentPath(receipt.id), {
      cookie: owner,
    });
    expect((original.body as StockDocumentResponse).document).toMatchObject({
      type: 'receipt',
      reversesDocumentId: null,
    });
    // Its own type has its own counter.
    const counters = await h.target.query<{ type: string; last_number: number }>(
      `select type, last_number from inventory_document_counter order by type`,
    );
    expect(counters.rows).toEqual([
      { type: 'receipt', last_number: 1 },
      { type: 'reversal', last_number: 1 },
    ]);
    const event = await h.target.query<{ payload: { type: string } }>(
      `select payload from outbox_event order by occurred_at desc, id desc limit 1`,
    );
    expect(event.rows[0]?.payload.type).toBe('reversal');
  });
});

describe('reversing an exit (S21, S23)', () => {
  it('puts back exactly what each kardex row took, layer by layer', async () => {
    const { h, owner, warehouse, product } = await seed();
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '5', '10')])),
    );
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '5', '12')])),
    );
    await h.target.query(
      `update inventory_layer set received_at = '2026-01-01T00:00:00Z' where unit_cost = 10`,
    );
    await h.target.query(
      `update inventory_layer set received_at = '2026-01-02T00:00:00Z' where unit_cost = 12`,
    );
    const exit = documentOf(
      await h.postDocument(owner, exitBody(warehouse.id, [exitLine(product.id, '7')])),
    );
    expect(await balanceOf(h, owner, warehouse.id, product.id)).toBe('3');
    const originalRows = await h.target.query<{ layer_id: string }>(
      `select layer_id from inventory_kardex where document_id = $1 order by unit_cost`,
      [exit.id],
    );

    const response = await h.postReversal(owner, exit.id, 'Se anuló la salida');

    expect(response.status).toBe(201);
    const reversal = documentOf(response);
    expect(reversal).toMatchObject({ type: 'reversal', reversesDocumentId: exit.id });
    expect(await balanceOf(h, owner, warehouse.id, product.id)).toBe('10');
    const layers = await h.target.query<{ unit_cost: string; quantity_remaining: string }>(
      `select unit_cost, quantity_remaining from inventory_layer order by received_at`,
    );
    expect(layers.rows).toEqual([
      { unit_cost: '10.00000000', quantity_remaining: '5.0000' },
      { unit_cost: '12.00000000', quantity_remaining: '5.0000' },
    ]);
    const rows = await h.target.query<{ quantity: string; layer_id: string; unit_cost: string }>(
      `select quantity, layer_id, unit_cost from inventory_kardex
        where document_id = $1 order by unit_cost`,
      [reversal.id],
    );
    expect(rows.rows.map((row) => [row.quantity, row.layer_id])).toEqual([
      ['5.0000', originalRows.rows[0]?.layer_id],
      ['2.0000', originalRows.rows[1]?.layer_id],
    ]);
  });

  it('restores the balance only for the uncovered part (S23)', async () => {
    const { h, owner, warehouse, product } = await seed();
    await h.setNegativeStock(owner, true);
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '5', '10')])),
    );
    const exit = documentOf(
      await h.postDocument(owner, exitBody(warehouse.id, [exitLine(product.id, '8')])),
    );
    expect(await balanceOf(h, owner, warehouse.id, product.id)).toBe('-3');

    const response = await h.postReversal(owner, exit.id, 'Se anuló la salida');

    expect(response.status).toBe(201);
    expect(await balanceOf(h, owner, warehouse.id, product.id)).toBe('5');
    const layers = await h.target.query<{ quantity_remaining: string }>(
      `select quantity_remaining from inventory_layer`,
    );
    expect(layers.rows).toEqual([{ quantity_remaining: '5.0000' }]);
    const rows = await h.target.query<{ quantity: string; uncovered: boolean }>(
      `select quantity, uncovered from inventory_kardex where document_id = $1
        order by uncovered`,
      [documentOf(response).id],
    );
    expect(rows.rows).toEqual([
      { quantity: '5.0000', uncovered: false },
      { quantity: '3.0000', uncovered: true },
    ]);
  });
});

describe('the rules of a reversal (S21, S24)', () => {
  it('refuses a second reversal of one document with 409 and writes nothing', async () => {
    const { h, owner, warehouse, product } = await seed();
    const receipt = documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '5', '10')])),
    );
    expect((await h.postReversal(owner, receipt.id, 'Llegó dañado')).status).toBe(201);
    const before = await h.counts();

    const response = await h.postReversal(owner, receipt.id, 'Otra vez');

    expect(response.status).toBe(409);
    expect(errorOf(response).message).toBe(INVENTORY_ERROR_MESSAGES.documentAlreadyReversed);
    expect(await h.counts()).toEqual(before);
  });

  it('refuses a reversal of a reversal with 409', async () => {
    const { h, owner, warehouse, product } = await seed();
    const receipt = documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '5', '10')])),
    );
    const reversal = documentOf(await h.postReversal(owner, receipt.id, 'Llegó dañado'));
    const before = await h.counts();

    const response = await h.postReversal(owner, reversal.id, 'Deshacer la corrección');

    expect(response.status).toBe(409);
    expect(errorOf(response).message).toBe(INVENTORY_ERROR_MESSAGES.reversalOfReversal);
    expect(await h.counts()).toEqual(before);
  });

  it('refuses reversing an entry whose layers a later exit consumed (S21)', async () => {
    const { h, owner, warehouse, product } = await seed();
    const receipt = documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '5', '10')])),
    );
    documentOf(await h.postDocument(owner, exitBody(warehouse.id, [exitLine(product.id, '2')])));
    const before = await h.counts();

    const response = await h.postReversal(owner, receipt.id, 'Llegó dañado');

    expect(response.status).toBe(409);
    expect(errorOf(response).message).toBe(INVENTORY_ERROR_MESSAGES.reversalLayersConsumed);
    expect(await h.counts()).toEqual(before);
    const layers = await h.target.query<{ quantity_remaining: string }>(
      `select quantity_remaining from inventory_layer`,
    );
    expect(layers.rows).toEqual([{ quantity_remaining: '3.0000' }]);
  });

  it('requires the reason, refuses a cashier and answers 404 for a missing document', async () => {
    const { h, owner, warehouse, product } = await seed();
    const receipt = documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '5', '10')])),
    );
    const cashier = await h.createUser(owner, 'cajera', 'cashier', CASHIER_PASSWORD);
    const before = await h.counts();

    const noReason = await h.postReversal(owner, receipt.id, ' ');
    expect(noReason.status).toBe(400);
    expect(errorOf(noReason).details).toEqual([
      INVENTORY_VALIDATION_MESSAGES.documentReasonRequired,
    ]);
    expect(errorOf(noReason).fieldErrors).toEqual([
      { field: 'reason', message: INVENTORY_VALIDATION_MESSAGES.documentReasonRequired },
    ]);

    const refused = await h.postReversal(cashier, receipt.id, 'Llegó dañado');
    expect(refused.status).toBe(403);
    expect(errorOf(refused).message).toBe(INVENTORY_ERROR_MESSAGES.forbidden);
    expect(refused.headers.get('cache-control')).toBe('no-store');

    const missing = await h.postReversal(owner, MISSING_ID, 'Llegó dañado');
    expect(missing.status).toBe(404);
    expect(errorOf(missing).message).toBe(INVENTORY_ERROR_MESSAGES.unknownDocument);

    const malformed = await h.request('POST', `${INVENTORY_PATHS.documents}/no-es-un-id/reversal`, {
      cookie: owner,
      body: { reason: 'Llegó dañado' },
    });
    expect(malformed.status).toBe(404);

    expect(await h.counts()).toEqual(before);
  });

  it('answers 401 without a session and nothing changes', async () => {
    const { h, owner, warehouse, product } = await seed();
    const receipt = documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '1', '10')])),
    );

    const response = await h.postReversal('', receipt.id, 'Llegó dañado');
    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});
