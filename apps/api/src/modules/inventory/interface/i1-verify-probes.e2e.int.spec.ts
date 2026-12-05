import {
  CATALOG_ERROR_MESSAGES,
  INVENTORY_ERROR_MESSAGES,
  INVENTORY_VALIDATION_MESSAGES,
  catalogProductPath,
  inventoryBalancesPath,
  inventoryDocumentPath,
  inventoryKardexPath,
  inventoryLayersPath,
  inventoryWarehouseDefaultPath,
  inventoryWarehousePath,
  type KardexListResponse,
  type StockBalanceListResponse,
  type StockDocumentResponse,
  type StockLayerListResponse,
} from '@mipyme-os/contracts';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CASHIER_PASSWORD,
  MANAGER_PASSWORD,
  MISSING_ID,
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
 * Durable probes of the inventory block (S17-S24).
 *
 * They were kept from the independent verification of I1 and cover what the suite of the
 * block proves from another angle: the balance is the sum of the kardex after mixed
 * operations, FIFO keeps one row per layer with its own cost and currency, decimals keep
 * their precision, parallel postings and reversals of the same rows never corrupt the
 * stock, the outbox gets one row per document, and the guards of the setting, the catalog
 * and the permissions answer what the specs say with nothing stored on a refusal.
 *
 * The PostgreSQL assertions talk to the integration database directly because the API has
 * no endpoint for the layers of an exit, the sandbox columns or the privilege surface.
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
  if (h === undefined) throw new Error('sin arnés');
  return h;
}

async function seed() {
  const h = harness();
  const owner = await h.setupOwner();
  const branchId = await h.mainBranch(owner);
  const warehouse = await h.createWarehouse(owner, branchId, 'Central');
  const unit = await h.createUnit(owner, 'Unidad', 'u');
  const product = await h.createProduct(owner, {
    sku: 'P-1',
    name: 'Camisa',
    baseUnitId: unit,
  });
  return { h, owner, branchId, warehouse, unit, product };
}

/** Exact integer-scaled decimal to plain string, independent of decimal.js. */
function plain(units: bigint, scale: number): string {
  const negative = units < 0n;
  const text = (negative ? -units : units).toString().padStart(scale + 1, '0');
  const integer = text.slice(0, text.length - scale);
  const fraction = text.slice(text.length - scale).replace(/0+$/u, '');
  const out = fraction === '' ? integer : `${integer}.${fraction}`;
  return negative ? `-${out}` : out;
}

describe('the durable probes of the inventory block (S17-S24)', () => {
  it('S17: first default, toggles A-B-A-B, inactive cannot default, stock blocks deactivation, audit', async () => {
    const h = harness();
    const owner = await h.setupOwner();
    const branchId = await h.mainBranch(owner);
    const a = await h.createWarehouse(owner, branchId, 'Central');
    const b = await h.createWarehouse(owner, branchId, 'Norte');
    expect(a.isDefault).toBe(true);
    expect(b.isDefault).toBe(false);

    const makeDefault = async (id: string) =>
      await h.request('POST', inventoryWarehouseDefaultPath(id), { cookie: owner });
    const states = async () => (await h.warehouses(owner)).map((w) => [w.name, w.isDefault]);
    for (let i = 0; i < 3; i += 1) {
      const target = i % 2 === 0 ? b : a;
      const expected = i % 2 === 0 ? 'Norte' : 'Central';
      expect((await makeDefault(target.id)).status).toBe(200);
      const rows = await states();
      expect(rows.filter((row) => row[1] === true)).toEqual([[expected, true]]);
    }
    // A fourth toggle returns to an earlier warehouse (B -> A -> B -> A).
    expect((await makeDefault(a.id)).status).toBe(200);

    // Inactive cannot be the default.
    expect(
      (await h.request('POST', inventoryWarehousePath(b.id, 'deactivate'), { cookie: owner }))
        .status,
    ).toBe(200);
    const inactiveDefault = await makeDefault(b.id);
    expect(inactiveDefault.status).toBe(409);
    expect(errorOf(inactiveDefault).message).toBe(
      INVENTORY_ERROR_MESSAGES.inactiveWarehouseCannotBeDefault,
    );
    expect((await h.warehouses(owner)).find((w) => w.id === b.id)?.isActive).toBe(false);
    await h.request('POST', inventoryWarehousePath(b.id, 'reactivate'), { cookie: owner });

    // Stock blocks deactivation.
    const otherUnit = await h.createUnit(owner, 'Unidad B', 'ub');
    const otherProduct = await h.createProduct(owner, {
      sku: 'P-B',
      name: 'Gorra',
      baseUnitId: otherUnit,
    });
    documentOf(await h.postDocument(owner, receiptBody(b.id, [line(otherProduct.id, '1')])));
    const blocked = await h.request('POST', inventoryWarehousePath(b.id, 'deactivate'), {
      cookie: owner,
    });
    expect(blocked.status).toBe(409);
    expect(errorOf(blocked).message).toBe(INVENTORY_ERROR_MESSAGES.warehouseHasStock);

    // Branch must exist; name unique per branch ignoring case.
    const noBranch = await h.request('POST', '/api/v1/inventory/warehouses', {
      cookie: owner,
      body: { branchId: MISSING_ID, name: 'Fantasma' },
    });
    expect(noBranch.status).toBe(404);
    expect(errorOf(noBranch).message).toBe(INVENTORY_ERROR_MESSAGES.unknownBranch);
    const duplicate = await h.request('POST', '/api/v1/inventory/warehouses', {
      cookie: owner,
      body: { branchId, name: 'central' },
    });
    expect(duplicate.status).toBe(409);
    expect(errorOf(duplicate).message).toBe(INVENTORY_ERROR_MESSAGES.duplicateWarehouseName);

    const audit = await h.target.query<{
      event: string;
      old_values: unknown;
      new_values: unknown;
    }>(`select event, old_values, new_values from inventory_audit_log order by occurred_at, id`);
    const events = audit.rows.map((row) => row.event);
    expect(events.filter((e) => e === 'warehouse_created')).toHaveLength(2);
    expect(events.filter((e) => e === 'warehouse_default_changed')).toHaveLength(4);
    expect(events).toContain('warehouse_deactivated');
    expect(events).toContain('warehouse_reactivated');
    const changed = audit.rows.filter((row) => row.event === 'warehouse_default_changed').at(-1);
    expect(changed?.old_values).toEqual({ isDefault: false });
    expect(changed?.new_values).toMatchObject({ isDefault: true });
  });

  it('S18: huge exponent, 15-digit quantity and 17-digit cost are 400 and store nothing', async () => {
    const { h, owner, warehouse, product } = await seed();
    const before = await h.counts();
    const cases = [
      line(product.id, '1e999999999'),
      line(product.id, '123456789012345'),
      line(product.id, '1', '12345678901234567'),
      line(product.id, '-1'),
      line(product.id, '1e40'),
    ];
    for (const candidate of cases) {
      const response = await h.postDocument(owner, receiptBody(warehouse.id, [candidate]));
      expect(response.status, JSON.stringify(candidate)).toBe(400);
    }
    expect(await h.counts()).toEqual(before);
  });

  it('S18: only stockable holds stock, variant rule and fractional-by-weight', async () => {
    const { h, owner, warehouse, unit, product } = await seed();
    const service = await h.createProduct(owner, {
      sku: 'S-1',
      name: 'Corte',
      baseUnitId: unit,
      type: 'service',
    });
    const notStockable = await h.postDocument(
      owner,
      receiptBody(warehouse.id, [line(service.id, '1')]),
    );
    expect(notStockable.status).toBe(400);
    expect(errorOf(notStockable).details).toEqual([INVENTORY_ERROR_MESSAGES.productNotStockable]);

    const variantProduct = await h.createProduct(owner, {
      sku: 'V-1',
      name: 'Playera',
      baseUnitId: unit,
    });
    const variant = await h.createVariant(owner, variantProduct.id, 'V-1-M', 'M');
    const missingVariant = await h.postDocument(
      owner,
      receiptBody(warehouse.id, [line(variantProduct.id, '1')]),
    );
    expect(missingVariant.status).toBe(400);
    expect(errorOf(missingVariant).details).toEqual([INVENTORY_ERROR_MESSAGES.variantRequired]);
    const withVariant = await h.postDocument(
      owner,
      receiptBody(warehouse.id, [line(variantProduct.id, '1', '10', 'CUP', variant.id)]),
    );
    expect(withVariant.status).toBe(201);
    const variantOnPlain = await h.postDocument(
      owner,
      receiptBody(warehouse.id, [line(product.id, '1', '10', 'CUP', variant.id)]),
    );
    expect(variantOnPlain.status).toBe(400);
    expect(errorOf(variantOnPlain).details).toEqual([INVENTORY_ERROR_MESSAGES.variantNotAllowed]);

    const fractional = await h.postDocument(
      owner,
      receiptBody(warehouse.id, [line(product.id, '1.5')]),
    );
    expect(fractional.status).toBe(400);
    expect(errorOf(fractional).details).toEqual([INVENTORY_ERROR_MESSAGES.invalidQuantity]);
    const byWeight = await h.createProduct(owner, {
      sku: 'W-1',
      name: 'Queso',
      baseUnitId: unit,
      soldByWeight: true,
    });
    expect(
      (await h.postDocument(owner, receiptBody(warehouse.id, [line(byWeight.id, '1.5')]))).status,
    ).toBe(201);
  });

  it('S18: the balance is the sum of the kardex after receipts, issues, adjustments and a reversal', async () => {
    const { h, owner, warehouse, product } = await seed();
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '10', '10')])),
    );
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '5', '12')])),
    );
    const issue = documentOf(
      await h.postDocument(owner, exitBody(warehouse.id, [exitLine(product.id, '8')])),
    );
    documentOf(
      await h.postDocument(owner, {
        warehouseId: warehouse.id,
        type: 'adjustment_in',
        reason: null,
        lines: [
          {
            productId: product.id,
            variantId: null,
            quantity: '3',
            unitCost: '7',
            currency: 'CUP',
          },
        ],
      }),
    );
    documentOf(
      await h.postDocument(
        owner,
        exitBody(warehouse.id, [exitLine(product.id, '1')], 'adjustment_out'),
      ),
    );
    expect((await h.postReversal(owner, issue.id, 'Error de captura')).status).toBe(201);

    const sums = await h.target.query<{ quantity: string; kardex: string }>(
      `select b.quantity, k.total as kardex
         from inventory_stock_balance b
         join (select warehouse_id, product_id, coalesce(variant_id, '00000000-0000-0000-0000-000000000000'::uuid) v,
                      sum(quantity) total
                 from inventory_kardex group by 1,2,3) k
           on k.warehouse_id = b.warehouse_id and k.product_id = b.product_id
          and k.v = coalesce(b.variant_id, '00000000-0000-0000-0000-000000000000'::uuid)`,
    );
    expect(sums.rows).toHaveLength(1);
    expect(Number(sums.rows[0]?.quantity)).toBe(Number(sums.rows[0]?.kardex));
    expect(Number(sums.rows[0]?.quantity)).toBe(17);

    const perLayer = await h.target.query(
      `select l.quantity_received, l.quantity_remaining,
              coalesce(sum(k.quantity), 0) as moved
         from inventory_layer l left join inventory_kardex k on k.layer_id = l.id
        group by l.id`,
    );
    for (const row of perLayer.rows as {
      quantity_received: string;
      quantity_remaining: string;
      moved: string;
    }[]) {
      // The signed kardex rows of a layer add up to its remainder, and it never exceeds
      // what it received.
      expect(Number(row.quantity_remaining)).toBe(Number(row.moved));
      expect(Number(row.quantity_remaining)).toBeGreaterThanOrEqual(0);
      expect(Number(row.quantity_remaining)).toBeLessThanOrEqual(Number(row.quantity_received));
    }
  });

  it('S18, S22: the kardex is append-only for the app role and the outbox publishes once', async () => {
    const { h, owner, warehouse, product } = await seed();
    documentOf(await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '2')])));
    const client = new pg.Client({ connectionString: h.target.databaseUrl });
    await client.connect();
    try {
      const code = async (statement: string): Promise<string | undefined> => {
        try {
          await client.query(statement);
          return undefined;
        } catch (error) {
          return (error as { code?: string }).code;
        }
      };
      expect(await code('update inventory_kardex set unit_cost = 0')).toBe('42501');
      expect(await code('delete from inventory_kardex')).toBe('42501');
      expect(await code('truncate table inventory_kardex')).toBe('42501');
      expect(await code('update inventory_audit_log set event = event')).toBe('42501');
      expect(
        await code(
          `insert into outbox_event (business_id, type, payload) values (gen_random_uuid(), 'inventory_document_posted', '{}'::jsonb)`,
        ),
      ).toBeDefined();
      await client.query('update outbox_event set published_at = now()');
      await expect(
        client.query(`update outbox_event set payload = '{"x":1}'::jsonb`),
      ).rejects.toThrow(/published_at/i);
      expect(await code('delete from outbox_event')).toBe('42501');
    } finally {
      await client.end();
    }
  });

  it('S19: FIFO oldest first, one row per layer with its own cost, currencies never summed, zero layers stay', async () => {
    const { h, owner, warehouse, product } = await seed();
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '5', '10', 'CUP')])),
    );
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '5', '12', 'USD')])),
    );
    await h.target.query(
      `update inventory_layer set received_at = '2026-01-01T00:00:00Z' where unit_cost = 10`,
    );
    await h.target.query(
      `update inventory_layer set received_at = '2026-01-02T00:00:00Z' where unit_cost = 12`,
    );
    const issue = documentOf(
      await h.postDocument(owner, exitBody(warehouse.id, [exitLine(product.id, '8')])),
    );
    // 5 CUP at 10 plus 3 USD at 12, never added into one amount.
    expect(issue.costs).toEqual([
      { currency: 'CUP', amount: '50' },
      { currency: 'USD', amount: '36' },
    ]);
    const rows = await h.target.query<{
      quantity: string;
      unit_cost: string;
      currency: string;
      layer_id: string | null;
    }>(
      `select k.quantity, k.unit_cost, k.currency, k.layer_id from inventory_kardex k
        join inventory_layer l on l.id = k.layer_id
        where k.document_id = $1 order by l.received_at`,
      [issue.id],
    );
    expect(rows.rows.map((r) => [r.quantity, r.unit_cost, r.currency])).toEqual([
      ['-5.0000', '10.00000000', 'CUP'],
      ['-3.0000', '12.00000000', 'USD'],
    ]);
    expect(rows.rows.every((r) => r.layer_id !== null)).toBe(true);
    const layers = await h.target.query<{ quantity_remaining: string }>(
      `select quantity_remaining from inventory_layer order by received_at`,
    );
    expect(layers.rows.map((r) => r.quantity_remaining)).toEqual(['0.0000', '2.0000']);
    const read = await h.request('GET', inventoryLayersPath({ productId: product.id }), {
      cookie: owner,
    });
    expect((read.body as StockLayerListResponse).layers).toHaveLength(1);
    const kardex = await h.request('GET', inventoryKardexPath({ documentId: issue.id }), {
      cookie: owner,
    });
    expect((kardex.body as KardexListResponse).entries).toHaveLength(2);
  });

  it('S19: high-precision and tiny costs serialise as plain decimals, the same on post and read', async () => {
    const { h, owner, warehouse, unit } = await seed();
    const byWeight = await h.createProduct(owner, {
      sku: 'W-HP',
      name: 'Harina',
      baseUnitId: unit,
      soldByWeight: true,
    });
    const big = documentOf(
      await h.postDocument(
        owner,
        receiptBody(warehouse.id, [line(byWeight.id, '12345.6789', '1234.12345678')]),
      ),
    );
    const expected = plain(123456789n * 123412345678n, 12);
    expect(big.costs).toEqual([{ currency: 'CUP', amount: expected }]);
    expect(big.costs[0]?.amount).not.toMatch(/e/i);
    const readBig = await h.request('GET', inventoryDocumentPath(big.id), { cookie: owner });
    expect((readBig.body as StockDocumentResponse).document.costs).toEqual(big.costs);

    const tiny = documentOf(
      await h.postDocument(
        owner,
        receiptBody(warehouse.id, [line(byWeight.id, '0.001', '0.0001')]),
      ),
    );
    expect(tiny.costs).toEqual([{ currency: 'CUP', amount: '0.0000001' }]);
    const readTiny = await h.request('GET', inventoryDocumentPath(tiny.id), { cookie: owner });
    expect((readTiny.body as StockDocumentResponse).document.costs).toEqual(tiny.costs);
  });

  it('S20: parallel exits over limited stock never go negative and the successes account for the consumption', async () => {
    const { h, owner, warehouse, product } = await seed();
    const admin = await h.createUser(owner, 'gerente1', 'admin', MANAGER_PASSWORD);
    const almacen = await h.createUser(owner, 'almacen1', 'warehouse', WAREHOUSE_PASSWORD);
    documentOf(await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '10')])));
    const cookies = [owner, admin, almacen, owner, admin, almacen];
    const responses = await Promise.all(
      cookies.map(
        async (cookie) =>
          await h.postDocument(cookie, exitBody(warehouse.id, [exitLine(product.id, '3')])),
      ),
    );
    const statuses = responses.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 201, 201, 409, 409, 409]);
    for (const r of responses.filter((candidate) => candidate.status === 409)) {
      expect(errorOf(r).message).toBe(INVENTORY_ERROR_MESSAGES.insufficientStock);
    }
    const balance = await h.target.query<{ quantity: string }>(
      `select quantity from inventory_stock_balance`,
    );
    expect(Number(balance.rows[0]?.quantity)).toBe(1);
    const consumed = await h.target.query<{ total: string }>(
      `select coalesce(sum(quantity), 0) as total from inventory_kardex where quantity < 0`,
    );
    expect(Number(consumed.rows[0]?.total)).toBe(-9);
    const remainder = await h.target.query<{ total: string }>(
      `select coalesce(sum(quantity_remaining), 0) as total from inventory_layer`,
    );
    expect(Number(remainder.rows[0]?.total)).toBe(1);
  });

  it('S20: opposite-order multi-line requests do not deadlock', async () => {
    const { h, owner, warehouse, unit, product } = await seed();
    const second = await h.createProduct(owner, {
      sku: 'P-2',
      name: 'Pantalón',
      baseUnitId: unit,
    });
    documentOf(
      await h.postDocument(
        owner,
        receiptBody(warehouse.id, [line(product.id, '10'), line(second.id, '10')]),
      ),
    );
    const [left, right] = await Promise.all([
      h.postDocument(
        owner,
        exitBody(warehouse.id, [exitLine(product.id, '2'), exitLine(second.id, '2')]),
      ),
      h.postDocument(
        owner,
        exitBody(warehouse.id, [exitLine(second.id, '2'), exitLine(product.id, '2')]),
      ),
    ]);
    expect([left.status, right.status]).toEqual([201, 201]);
  });

  it('S20: parallel receipts keep every layer and hand out sequential unique numbers', async () => {
    const { h, owner, warehouse, product } = await seed();
    const admin = await h.createUser(owner, 'gerente2', 'admin', MANAGER_PASSWORD);
    const almacen = await h.createUser(owner, 'almacen2', 'warehouse', WAREHOUSE_PASSWORD);
    const cookies = [owner, admin, almacen, owner, admin];
    const responses = await Promise.all(
      cookies.map(
        async (cookie) =>
          await h.postDocument(cookie, receiptBody(warehouse.id, [line(product.id, '1')])),
      ),
    );
    expect(responses.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    const numbers = responses.map((r) => documentOf(r).number).sort((a, b) => a - b);
    expect(numbers).toEqual([1, 2, 3, 4, 5]);
    const balance = await h.target.query<{ quantity: string }>(
      `select quantity from inventory_stock_balance`,
    );
    expect(Number(balance.rows[0]?.quantity)).toBe(5);
    const layers = await h.target.query<{ n: number }>(
      `select count(*)::int as n from inventory_layer`,
    );
    expect(layers.rows[0]?.n).toBe(5);
    const outbox = await h.target.query<{ n: number }>(
      `select count(*)::int as n from outbox_event`,
    );
    expect(outbox.rows[0]?.n).toBe(5);
  });

  it('S21: document rules, one reversal, never a reversal of a reversal, never edited', async () => {
    const { h, owner, warehouse, product } = await seed();
    const empty = await h.postDocument(owner, receiptBody(warehouse.id, []));
    expect(empty.status).toBe(400);
    expect(errorOf(empty).details).toEqual([INVENTORY_ERROR_MESSAGES.emptyDocument]);
    const duplicate = await h.postDocument(
      owner,
      receiptBody(warehouse.id, [line(product.id, '1'), line(product.id, '2')]),
    );
    expect(duplicate.status).toBe(400);
    expect(errorOf(duplicate).details).toEqual([INVENTORY_ERROR_MESSAGES.duplicateDocumentLine]);
    const noReason = await h.postDocument(owner, {
      warehouseId: warehouse.id,
      type: 'issue',
      reason: null,
      lines: [exitLine(product.id, '1')],
    });
    expect(noReason.status).toBe(400);
    expect(errorOf(noReason).details).toEqual([
      INVENTORY_VALIDATION_MESSAGES.documentReasonRequired,
    ]);
    const exitWithCost = await h.postDocument(owner, {
      warehouseId: warehouse.id,
      type: 'adjustment_out',
      reason: null,
      lines: [line(product.id, '1', '10')],
    });
    expect(exitWithCost.status).toBe(400);
    expect(errorOf(exitWithCost).details).toEqual([INVENTORY_ERROR_MESSAGES.costNotAllowed]);
    const adjustmentWithoutCost = await h.postDocument(owner, {
      warehouseId: warehouse.id,
      type: 'adjustment_in',
      reason: null,
      lines: [{ productId: product.id, variantId: null, quantity: '1' }],
    });
    expect(adjustmentWithoutCost.status).toBe(400);
    expect(errorOf(adjustmentWithoutCost).details).toEqual([
      INVENTORY_ERROR_MESSAGES.missingUnitCost,
    ]);

    const before = await h.counts();
    const receipt = documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '4')])),
    );
    expect(
      (
        await h.request('PATCH', inventoryDocumentPath(receipt.id), {
          cookie: owner,
          body: { reason: 'otro' },
        })
      ).status,
    ).toBe(404);
    expect(
      (await h.request('DELETE', inventoryDocumentPath(receipt.id), { cookie: owner })).status,
    ).toBe(404);
    expect(await h.counts()).toEqual({
      ...before,
      documents: before.documents + 1,
      lines: before.lines + 1,
      layers: before.layers + 1,
      balances: before.balances + 1,
      kardex: before.kardex + 1,
      counters: before.counters + 1,
      outbox: before.outbox + 1,
    });

    const reversal = documentOf(await h.postReversal(owner, receipt.id, 'Compra equivocada'));
    expect(reversal.type).toBe('reversal');
    expect(reversal.reversesDocumentId).toBe(receipt.id);
    const second = await h.postReversal(owner, receipt.id, 'Otra vez');
    expect(second.status).toBe(409);
    expect(errorOf(second).message).toBe(INVENTORY_ERROR_MESSAGES.documentAlreadyReversed);
    const ofReversal = await h.postReversal(owner, reversal.id, 'Corregir la corrección');
    expect(ofReversal.status).toBe(409);
    expect(errorOf(ofReversal).message).toBe(INVENTORY_ERROR_MESSAGES.reversalOfReversal);

    const entry = documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '10')])),
    );
    documentOf(await h.postDocument(owner, exitBody(warehouse.id, [exitLine(product.id, '3')])));
    const consumed = await h.postReversal(owner, entry.id, 'No debía entrar');
    expect(consumed.status).toBe(409);
    expect(errorOf(consumed).message).toBe(INVENTORY_ERROR_MESSAGES.reversalLayersConsumed);
  });

  it('S21: a reversal restores the layers exactly, and an uncovered row restores the balance only', async () => {
    const { h, owner, warehouse, unit, product } = await seed();
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '10', '10')])),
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
    const issue = documentOf(
      await h.postDocument(owner, exitBody(warehouse.id, [exitLine(product.id, '8')])),
    );
    expect((await h.postReversal(owner, issue.id, 'Salida equivocada')).status).toBe(201);
    const layers = await h.target.query<{ quantity_remaining: string }>(
      `select quantity_remaining from inventory_layer order by received_at`,
    );
    expect(layers.rows.map((r) => r.quantity_remaining)).toEqual(['10.0000', '5.0000']);

    const fresh = await h.createProduct(owner, {
      sku: 'P-NEG',
      name: 'Sin capas',
      baseUnitId: unit,
    });
    await h.setNegativeStock(owner, true);
    const uncovered = documentOf(
      await h.postDocument(owner, exitBody(warehouse.id, [exitLine(fresh.id, '3')])),
    );
    const rows = await h.target.query<{
      quantity: string;
      unit_cost: string;
      currency: string;
      layer_id: string | null;
      uncovered: boolean;
    }>(
      `select quantity, unit_cost, currency, layer_id, uncovered from inventory_kardex where document_id = $1`,
      [uncovered.id],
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
    expect((await h.postReversal(owner, uncovered.id, 'Sin existencias')).status).toBe(201);
    const after = await h.target.query<{ n: number }>(
      `select count(*)::int as n from inventory_layer where product_id = $1`,
      [fresh.id],
    );
    expect(after.rows[0]?.n).toBe(0);
    const balance = await h.target.query<{ quantity: string }>(
      `select quantity from inventory_stock_balance where product_id = $1`,
      [fresh.id],
    );
    expect(Number(balance.rows[0]?.quantity)).toBe(0);
  });

  it('S23: the setting is off by default, owner only, audited, and the uncovered part uses the latest layer cost', async () => {
    const { h, owner, warehouse, product } = await seed();
    const admin = await h.createUser(owner, 'gerente3', 'admin', MANAGER_PASSWORD);
    const cashier = await h.createUser(owner, 'cajera3', 'cashier', CASHIER_PASSWORD);
    const read = await h.request('GET', '/api/v1/inventory/settings', { cookie: cashier });
    expect(read.status).toBe(200);
    expect(read.body).toEqual({ settings: { allowNegativeStock: false } });
    const before = await h.counts();
    for (const cookie of [admin, cashier]) {
      const refused = await h.request('PUT', '/api/v1/inventory/settings', {
        cookie,
        body: { allowNegativeStock: true },
      });
      expect(refused.status).toBe(403);
      expect(errorOf(refused).message).toBe(INVENTORY_ERROR_MESSAGES.forbidden);
    }
    expect(await h.counts()).toEqual(before);
    const enabled = await h.request('PUT', '/api/v1/inventory/settings', {
      cookie: owner,
      body: { allowNegativeStock: true },
    });
    expect(enabled.status).toBe(200);
    const audit = await h.target.query<{
      event: string;
      old_values: unknown;
      new_values: unknown;
    }>(
      `select event, old_values, new_values from inventory_audit_log where target_kind = 'inventory_settings'`,
    );
    expect(audit.rows).toEqual([
      {
        event: 'negative_stock_enabled',
        old_values: { allowNegativeStock: false },
        new_values: { allowNegativeStock: true },
      },
    ]);

    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '2', '7')])),
    );
    const short = documentOf(
      await h.postDocument(owner, exitBody(warehouse.id, [exitLine(product.id, '5')])),
    );
    const rows = await h.target.query<{
      quantity: string;
      unit_cost: string;
      uncovered: boolean;
    }>(
      `select quantity, unit_cost, uncovered from inventory_kardex where document_id = $1 order by uncovered`,
      [short.id],
    );
    expect(rows.rows.map((r) => [r.quantity, r.unit_cost, r.uncovered])).toEqual([
      ['-2.0000', '7.00000000', false],
      ['-3.0000', '7.00000000', true],
    ]);
  });

  it('S23: the catalog refuses the base unit and the weight rule once the product holds stock', async () => {
    const { h, owner, warehouse, unit } = await seed();
    const other = await h.createUnit(owner, 'Caja', 'cj');
    const weighed = await h.createProduct(owner, {
      sku: 'W-G',
      name: 'Queso',
      baseUnitId: unit,
      soldByWeight: true,
    });
    documentOf(await h.postDocument(owner, receiptBody(warehouse.id, [line(weighed.id, '1')])));
    const patch = async (body: Record<string, unknown>) =>
      await h.request('PATCH', catalogProductPath(weighed.id), {
        cookie: owner,
        body: {
          sku: 'W-G',
          name: 'Queso',
          categoryId: null,
          baseUnitId: unit,
          soldByWeight: true,
          ...body,
        },
      });
    const unitChange = await patch({ baseUnitId: other });
    expect(unitChange.status).toBe(409);
    expect(errorOf(unitChange).message).toBe(CATALOG_ERROR_MESSAGES.productHasStock);
    const weightOff = await patch({ soldByWeight: false });
    expect(weightOff.status).toBe(409);
    expect(errorOf(weightOff).message).toBe(CATALOG_ERROR_MESSAGES.productHasStock);
    expect((await patch({ name: 'Queso fresco' })).status).toBe(200);
    // An untouched product still changes both.
    const untouched = await h.createProduct(owner, {
      sku: 'W-F',
      name: 'Mantequilla',
      baseUnitId: unit,
      soldByWeight: true,
    });
    const moved = await h.request('PATCH', catalogProductPath(untouched.id), {
      cookie: owner,
      body: {
        sku: 'W-F',
        name: 'Mantequilla',
        categoryId: null,
        baseUnitId: other,
        soldByWeight: false,
      },
    });
    expect(moved.status).toBe(200);
  });

  it('S24: viewInventory for every role, cashier writes refused, no session 401, no-store everywhere', async () => {
    const { h, owner, warehouse, product } = await seed();
    const cashier = await h.createUser(owner, 'cajera4', 'cashier', CASHIER_PASSWORD);
    const paths = [
      '/api/v1/inventory/warehouses',
      '/api/v1/inventory/balances',
      '/api/v1/inventory/kardex',
      '/api/v1/inventory/layers',
      '/api/v1/inventory/documents',
      '/api/v1/inventory/settings',
    ];
    for (const path of paths) {
      const ok = await h.request('GET', path, { cookie: cashier });
      expect(ok.status, path).toBe(200);
      expect(ok.headers.get('cache-control'), path).toBe('no-store');
      const anonymous = await h.request('GET', path);
      expect(anonymous.status, path).toBe(401);
      expect(anonymous.headers.get('cache-control'), path).toBe('no-store');
    }
    const before = await h.counts();
    const refused = await h.postDocument(
      cashier,
      receiptBody(warehouse.id, [line(product.id, '1')]),
    );
    expect(refused.status).toBe(403);
    expect(errorOf(refused).message).toBe(INVENTORY_ERROR_MESSAGES.forbidden);
    expect(refused.headers.get('cache-control')).toBe('no-store');
    expect(await h.counts()).toEqual(before);
    const readBalances = await h.request('GET', inventoryBalancesPath({ productId: product.id }), {
      cookie: cashier,
    });
    expect((readBalances.body as StockBalanceListResponse).balances).toEqual([]);
  });

  it('S21, S22: exactly one parallel reversal wins, and every posted document has one outbox event', async () => {
    const { h, owner, warehouse, product } = await seed();
    const receipt = documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '4')])),
    );
    const before = await h.counts();
    const refused = await h.postDocument(
      owner,
      exitBody(warehouse.id, [exitLine(product.id, '99')]),
    );
    expect(refused.status).toBe(409);
    expect(await h.counts()).toEqual(before);

    const reversals = await Promise.all([
      h.postReversal(owner, receipt.id, 'Corrección uno'),
      h.postReversal(owner, receipt.id, 'Corrección dos'),
      h.postReversal(owner, receipt.id, 'Corrección tres'),
    ]);
    const statuses = reversals.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409, 409]);
    const winner = reversals.find((r) => r.status === 201);
    if (winner === undefined) {
      throw new Error('ninguna reversión ganó');
    }
    const reversal = documentOf(winner);
    const eventCount = await h.target.query<{ document_id: string | null; n: number }>(
      `select payload->>'documentId' as document_id, count(*)::int as n from outbox_event group by 1`,
    );
    expect(eventCount.rows.map((row) => row.n)).toEqual([1, 1]);
    expect(eventCount.rows.map((row) => row.document_id).sort()).toEqual(
      [receipt.id, reversal.id].sort(),
    );
  });

  it('boundaries: the largest storable quantity and cost are accepted, a rename conflict is 409, adjustments reverse both ways', async () => {
    const { h, owner, warehouse, unit } = await seed();
    const byWeight = await h.createProduct(owner, {
      sku: 'W-MAX',
      name: 'Arena',
      baseUnitId: unit,
      soldByWeight: true,
    });
    const maxReceipt = await h.postDocument(
      owner,
      receiptBody(warehouse.id, [
        line(byWeight.id, '12345678901234.5678', '9999999999999999.99999999'),
      ]),
    );
    expect(maxReceipt.status, JSON.stringify(maxReceipt.body)).toBe(201);
    const zero = await h.postDocument(owner, receiptBody(warehouse.id, [line(byWeight.id, '0')]));
    expect(zero.status).toBe(400);
    expect(errorOf(zero).details).toEqual([INVENTORY_ERROR_MESSAGES.quantityNotPositive]);
    const other = await h.createWarehouse(owner, await h.mainBranch(owner), 'Sucursal');
    const conflict = await h.request('PATCH', inventoryWarehousePath(other.id), {
      cookie: owner,
      body: { name: 'central' },
    });
    expect(conflict.status).toBe(409);
    expect(errorOf(conflict).message).toBe(INVENTORY_ERROR_MESSAGES.duplicateWarehouseName);
    const product2 = await h.createProduct(owner, {
      sku: 'P-ADJ',
      name: 'Bolsa',
      baseUnitId: unit,
    });
    const entry = documentOf(
      await h.postDocument(owner, {
        warehouseId: warehouse.id,
        type: 'adjustment_in',
        reason: null,
        lines: [
          {
            productId: product2.id,
            variantId: null,
            quantity: '4',
            unitCost: '3',
            currency: 'CUP',
          },
        ],
      }),
    );
    const reversedEntry = await h.postReversal(owner, entry.id, 'Entrada mal contada');
    expect(reversedEntry.status).toBe(201);
    expect(documentOf(reversedEntry).reversesDocumentId).toBe(entry.id);
    const balanceZero = await h.target.query<{ quantity: string }>(
      'select quantity from inventory_stock_balance where product_id = $1',
      [product2.id],
    );
    expect(Number(balanceZero.rows[0]?.quantity)).toBe(0);
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product2.id, '6', '5')])),
    );
    const outEntry = documentOf(
      await h.postDocument(owner, {
        warehouseId: warehouse.id,
        type: 'adjustment_out',
        reason: null,
        lines: [{ productId: product2.id, variantId: null, quantity: '2' }],
      }),
    );
    const reversedOut = await h.postReversal(owner, outEntry.id, 'Salida mal contada');
    expect(reversedOut.status).toBe(201);
    const balanceBack = await h.target.query<{ quantity: string }>(
      'select quantity from inventory_stock_balance where product_id = $1',
      [product2.id],
    );
    expect(Number(balanceBack.rows[0]?.quantity)).toBe(6);
  });
});
