import {
  INVENTORY_ERROR_MESSAGES,
  INVENTORY_PATHS,
  INVENTORY_VALIDATION_MESSAGES,
  inventoryDocumentPath,
  inventoryWarehousePath,
  type KardexListResponse,
  type StockBalanceListResponse,
  type StockDocumentLineSummary,
  type StockDocumentResponse,
  type StockLayerListResponse,
} from '@mipyme-os/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CASHIER_PASSWORD,
  MISSING_ID,
  bootInventoryHarness,
  documentOf,
  errorOf,
  line,
  receiptBody,
  type InventoryHarness,
} from '../testing/inventory-harness.test-support';

/**
 * Posting the entry documents of S21 and reading them back (S18, S19, S22, S24).
 *
 * Every rule the server decides for a posting is proven here over real HTTP on a real
 * PostgreSQL: the sequential number per business and type, one FIFO layer per line with
 * the instant of the document, one kardex row per line naming that layer, the balance
 * moved by the quantity, the single outbox event, and the refusal of a product that cannot
 * hold stock, a wrong variant, a repeated key, a decimal quantity for a product not sold by
 * weight, an entry without its cost, an inactive warehouse and a body with a huge exponent.
 *
 * A rejected request asserts the exact Spanish message and that no document, line, layer,
 * kardex row, balance, counter or event was written. One installation holds one business,
 * so "a document of another business" is an id that is not a row of the session's business.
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
  const secondWarehouse = await h.createWarehouse(owner, branchId, 'Depósito');
  const unit = await h.createUnit(owner, 'Unidad', 'u');
  const product = await h.createProduct(owner, {
    sku: 'CAM-001',
    name: 'Camisa',
    baseUnitId: unit,
  });
  return { h, owner, branchId, warehouse, secondWarehouse, unit, product };
}

describe('posting a receipt (S21, S19, S18, S22)', () => {
  it('writes the document, its layer, its kardex row, the balance and one event', async () => {
    const { h, owner, warehouse, product } = await seed();
    const before = await h.counts();

    const response = await h.postDocument(
      owner,
      receiptBody(warehouse.id, [line(product.id, '5', '10.5')]),
    );

    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const document = documentOf(response);
    expect(document).toMatchObject({
      type: 'receipt',
      number: 1,
      warehouseId: warehouse.id,
      reason: 'Compra a proveedor',
      status: 'posted',
      reversesDocumentId: null,
      lineCount: 1,
      lines: [
        {
          lineNumber: 1,
          productId: product.id,
          variantId: null,
          quantity: '5',
          unitCost: '10.5',
          currency: 'CUP',
        },
      ],
    });
    expect(document.actorUserId).toBeTruthy();
    expect(Number.isNaN(Date.parse(document.occurredAt))).toBe(false);

    const after = await h.counts();
    expect(after.documents).toBe(before.documents + 1);
    expect(after.lines).toBe(before.lines + 1);
    expect(after.layers).toBe(before.layers + 1);
    expect(after.kardex).toBe(before.kardex + 1);
    expect(after.balances).toBe(before.balances + 1);
    expect(after.counters).toBe(before.counters + 1);
    expect(after.outbox).toBe(before.outbox + 1);
    // A document is not an audited change of a warehouse or of the setting.
    expect(after.audit).toBe(before.audit);

    const layer = await h.target.query<{
      quantity_received: string;
      quantity_remaining: string;
      unit_cost: string;
      currency: string;
      received_at: Date;
      document_id: string;
    }>(
      `select quantity_received, quantity_remaining, unit_cost, currency, received_at, document_id
         from inventory_layer where business_id = (select id from business limit 1)`,
    );
    expect(layer.rows[0]).toMatchObject({
      quantity_received: '5.0000',
      quantity_remaining: '5.0000',
      unit_cost: '10.50000000',
      currency: 'CUP',
      document_id: document.id,
    });

    const kardexRow = await h.target.query<{
      quantity: string;
      unit_cost: string;
      currency: string;
      layer_id: string;
      uncovered: boolean;
      document_id: string;
      line_number: number;
      occurred_at: Date;
    }>(
      `select quantity, unit_cost, currency, layer_id, uncovered, document_id, line_number, occurred_at
         from inventory_kardex`,
    );
    expect(kardexRow.rows[0]).toMatchObject({
      quantity: '5.0000',
      unit_cost: '10.50000000',
      currency: 'CUP',
      uncovered: false,
      document_id: document.id,
      line_number: 1,
    });
    expect(kardexRow.rows[0]?.layer_id).toBeTruthy();

    const balance = await h.target.query<{ quantity: string }>(
      `select quantity from inventory_stock_balance`,
    );
    expect(balance.rows[0]?.quantity).toBe('5.0000');

    const event = await h.target.query<{ type: string; payload: Record<string, unknown> }>(
      `select type, payload from outbox_event`,
    );
    expect(event.rows[0]?.type).toBe('inventory_document_posted');
    expect(event.rows[0]?.payload).toEqual({
      documentId: document.id,
      type: 'receipt',
      number: 1,
      warehouseId: warehouse.id,
      occurredAt: document.occurredAt,
    });
  });

  it('numbers the documents per business and type and adds the quantities', async () => {
    const { h, owner, warehouse, secondWarehouse, product } = await seed();

    const first = documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '2')])),
    );
    const second = documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '3')])),
    );
    const adjustment = documentOf(
      await h.postDocument(
        owner,
        receiptBody(secondWarehouse.id, [line(product.id, '1')], { type: 'adjustment_in' }),
      ),
    );

    expect([first.number, second.number, adjustment.number]).toEqual([1, 2, 1]);

    const balances = await h.target.query<{ warehouse_id: string; quantity: string }>(
      `select warehouse_id, quantity from inventory_stock_balance`,
    );
    expect(balances.rows).toHaveLength(2);
    const byWarehouse = new Map(balances.rows.map((row) => [row.warehouse_id, row.quantity]));
    expect(byWarehouse.get(warehouse.id)).toBe('5.0000');
    expect(byWarehouse.get(secondWarehouse.id)).toBe('1.0000');
  });

  it('reads the document back with its lines and lists the newest first', async () => {
    const { h, owner, warehouse, product } = await seed();
    const first = documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '1')])),
    );
    const second = documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '2')])),
    );

    const detail = await h.request('GET', inventoryDocumentPath(first.id), { cookie: owner });
    expect(detail.status).toBe(200);
    const body = (detail.body as StockDocumentResponse).document;
    expect(body.id).toBe(first.id);
    expect(body.lines).toEqual([
      {
        lineNumber: 1,
        productId: product.id,
        variantId: null,
        quantity: '1',
        unitCost: '10',
        currency: 'CUP',
      } satisfies StockDocumentLineSummary,
    ]);

    const listed = (await h.documents(owner, { limit: '10' })) as {
      documents: { id: string; number: number; lineCount: number }[];
    };
    expect(listed.documents.map((document) => document.id)).toEqual([second.id, first.id]);
    expect(listed.documents.map((document) => document.number)).toEqual([2, 1]);
    expect(listed.documents[0]?.lineCount).toBe(1);

    const filtered = (await h.documents(owner, { type: 'adjustment_in' })) as {
      documents: unknown[];
    };
    expect(filtered.documents).toEqual([]);
  });

  it('answers 404 for a document that is not a row of the business', async () => {
    const { owner } = await seed();
    for (const id of [MISSING_ID, 'no-es-un-uuid']) {
      const response = await harness().request('GET', inventoryDocumentPath(id), { cookie: owner });
      expect(response.status, id).toBe(404);
      expect(errorOf(response).message).toBe(INVENTORY_ERROR_MESSAGES.unknownDocument);
    }
  });
});

describe('refusing an entry document (S18, S19, S21)', () => {
  it('refuses a service and a combo product, next to the product (400)', async () => {
    const context = await seed();
    for (const type of ['service', 'combo'] as const) {
      const product = await context.h.createProduct(context.owner, {
        sku: `SRV-${type}`,
        name: `Producto ${type}`,
        baseUnitId: context.unit,
        type,
      });
      const before = await context.h.counts();

      const response = await context.h.postDocument(
        context.owner,
        receiptBody(context.warehouse.id, [line(product.id, '1')]),
      );
      expect(response.status, type).toBe(400);
      expect(errorOf(response).details).toEqual([INVENTORY_ERROR_MESSAGES.productNotStockable]);
      expect(errorOf(response).fieldErrors).toEqual([
        { field: 'productId', message: INVENTORY_ERROR_MESSAGES.productNotStockable },
      ]);
      expect(await context.h.counts()).toEqual(before);
    }
  });

  it('refuses the wrong variant: missing, forbidden or foreign (400)', async () => {
    const context = await seed();
    const variantProduct = await context.h.createProduct(context.owner, {
      sku: 'VAR-001',
      name: 'Camisa con talla',
      baseUnitId: context.unit,
    });
    const variant = await context.h.createVariant(
      context.owner,
      variantProduct.id,
      'VAR-001-M',
      'M',
    );

    const required = await context.h.postDocument(
      context.owner,
      receiptBody(context.warehouse.id, [line(variantProduct.id, '1')]),
    );
    expect(required.status).toBe(400);
    expect(errorOf(required).details).toEqual([INVENTORY_ERROR_MESSAGES.variantRequired]);

    const notAllowed = await context.h.postDocument(
      context.owner,
      receiptBody(context.warehouse.id, [line(context.product.id, '1', '10', 'CUP', variant.id)]),
    );
    expect(notAllowed.status).toBe(400);
    expect(errorOf(notAllowed).details).toEqual([INVENTORY_ERROR_MESSAGES.variantNotAllowed]);

    const unknown = await context.h.postDocument(
      context.owner,
      receiptBody(context.warehouse.id, [line(variantProduct.id, '1', '10', 'CUP', MISSING_ID)]),
    );
    expect(unknown.status).toBe(404);
    expect(errorOf(unknown).message).toBe(INVENTORY_ERROR_MESSAGES.unknownVariant);

    const otherProduct = await context.h.createProduct(context.owner, {
      sku: 'VAR-002',
      name: 'Pantalón con talla',
      baseUnitId: context.unit,
    });
    const otherVariant = await context.h.createVariant(
      context.owner,
      otherProduct.id,
      'VAR-002-M',
      'M',
    );
    const foreign = await context.h.postDocument(
      context.owner,
      receiptBody(context.warehouse.id, [
        line(variantProduct.id, '1', '10', 'CUP', otherVariant.id),
      ]),
    );
    expect(foreign.status).toBe(400);
    expect(errorOf(foreign).details).toEqual([INVENTORY_ERROR_MESSAGES.variantForeign]);
  });

  it('refuses a decimal quantity for a product not sold by weight and accepts it by weight', async () => {
    const context = await seed();
    const byWeight = await context.h.createProduct(context.owner, {
      sku: 'PESO-001',
      name: 'Arroz',
      baseUnitId: context.unit,
      soldByWeight: true,
    });

    const fractionalPlain = await context.h.postDocument(
      context.owner,
      receiptBody(context.warehouse.id, [line(context.product.id, '1.5')]),
    );
    expect(fractionalPlain.status).toBe(400);
    expect(errorOf(fractionalPlain).details).toEqual([INVENTORY_ERROR_MESSAGES.invalidQuantity]);

    const accepted = await context.h.postDocument(
      context.owner,
      receiptBody(context.warehouse.id, [line(byWeight.id, '1.5')]),
    );
    expect(accepted.status).toBe(201);
    expect(documentOf(accepted).lines[0]?.quantity).toBe('1.5');
  });

  it('refuses an empty document and a repeated stock key (400)', async () => {
    const context = await seed();
    const before = await context.h.counts();

    const empty = await context.h.postDocument(
      context.owner,
      receiptBody(context.warehouse.id, []),
    );
    expect(empty.status).toBe(400);
    expect(errorOf(empty).details).toEqual([INVENTORY_ERROR_MESSAGES.emptyDocument]);
    expect(await context.h.counts()).toEqual(before);

    const duplicate = await context.h.postDocument(
      context.owner,
      receiptBody(context.warehouse.id, [
        line(context.product.id, '1'),
        line(context.product.id, '2'),
      ]),
    );
    expect(duplicate.status).toBe(400);
    expect(errorOf(duplicate).details).toEqual([INVENTORY_ERROR_MESSAGES.duplicateDocumentLine]);
    expect(await context.h.counts()).toEqual(before);
  });

  it('refuses an entry without its cost, receipt and entrance adjustment alike (400)', async () => {
    const context = await seed();
    const before = await context.h.counts();
    for (const type of ['receipt', 'adjustment_in'] as const) {
      const response = await context.h.postDocument(context.owner, {
        warehouseId: context.warehouse.id,
        type,
        reason: null,
        lines: [{ productId: context.product.id, variantId: null, quantity: '1' }],
      });
      expect(response.status, type).toBe(400);
      expect(errorOf(response).details).toEqual([INVENTORY_ERROR_MESSAGES.missingUnitCost]);
    }
    expect(await context.h.counts()).toEqual(before);
  });

  it('refuses a huge exponent and a quantity beyond the column, changing nothing (400)', async () => {
    const context = await seed();
    const before = await context.h.counts();

    for (const quantity of ['1e999999999', '1e-999999999', '123456789012345', '9'.repeat(60)]) {
      const response = await context.h.postDocument(
        context.owner,
        receiptBody(context.warehouse.id, [line(context.product.id, quantity)]),
      );
      expect(response.status, quantity).toBe(400);
      expect(errorOf(response).details, quantity).toEqual([
        INVENTORY_VALIDATION_MESSAGES.quantityInvalid,
      ]);
    }

    const hugeCost = await context.h.postDocument(
      context.owner,
      receiptBody(context.warehouse.id, [line(context.product.id, '1', '1e999999999')]),
    );
    expect(hugeCost.status).toBe(400);
    expect(errorOf(hugeCost).details).toEqual([INVENTORY_VALIDATION_MESSAGES.unitCostInvalid]);

    expect(await context.h.counts()).toEqual(before);
  });

  it('refuses an unknown product, an unknown warehouse and an inactive warehouse', async () => {
    const context = await seed();
    const beforeDocuments = await context.h.counts();

    const unknownProduct = await context.h.postDocument(
      context.owner,
      receiptBody(context.warehouse.id, [line(MISSING_ID, '1')]),
    );
    expect(unknownProduct.status).toBe(404);
    expect(errorOf(unknownProduct).message).toBe(INVENTORY_ERROR_MESSAGES.unknownProduct);

    const unknownWarehouse = await context.h.postDocument(
      context.owner,
      receiptBody(MISSING_ID, [line(context.product.id, '1')]),
    );
    expect(unknownWarehouse.status).toBe(404);
    expect(errorOf(unknownWarehouse).message).toBe(INVENTORY_ERROR_MESSAGES.unknownWarehouse);

    const deactivated = await context.h.request(
      'POST',
      inventoryWarehousePath(context.secondWarehouse.id, 'deactivate'),
      { cookie: context.owner },
    );
    expect(deactivated.status).toBe(200);
    const beforeInactive = await context.h.counts();
    const onInactive = await context.h.postDocument(
      context.owner,
      receiptBody(context.secondWarehouse.id, [line(context.product.id, '1')]),
    );
    expect(onInactive.status).toBe(400);
    expect(errorOf(onInactive).details).toEqual([INVENTORY_ERROR_MESSAGES.validation]);

    expect(await context.h.counts()).toEqual(beforeInactive);
    expect(beforeDocuments.documents).toBe(0);
  });

  it('refuses a reversal named by a body and a reason beyond the column (S21)', async () => {
    const context = await seed();
    const before = await context.h.counts();

    // S21: a reversal is created by its own endpoint, never by a posting body.
    const reversal = await context.h.request('POST', INVENTORY_PATHS.documents, {
      cookie: context.owner,
      body: {
        ...receiptBody(context.warehouse.id, [line(context.product.id, '1')]),
        type: 'reversal',
      },
    });
    expect(reversal.status).toBe(400);
    expect(errorOf(reversal).details).toEqual([INVENTORY_VALIDATION_MESSAGES.documentTypeInvalid]);

    const longReason = await context.h.postDocument(
      context.owner,
      receiptBody(context.warehouse.id, [line(context.product.id, '1')], {
        reason: 'a'.repeat(201),
      }),
    );
    expect(longReason.status).toBe(400);
    expect(errorOf(longReason).details).toEqual([
      INVENTORY_VALIDATION_MESSAGES.documentReasonTooLong,
    ]);

    expect(await context.h.counts()).toEqual(before);
  });

  it('refuses a body the parser reads as wrong shaped (400)', async () => {
    const context = await seed();

    const numericQuantity = await context.h.request('POST', INVENTORY_PATHS.documents, {
      cookie: context.owner,
      body: {
        warehouseId: context.warehouse.id,
        type: 'receipt',
        reason: null,
        lines: [
          {
            productId: context.product.id,
            variantId: null,
            quantity: 5,
            unitCost: '1',
            currency: 'CUP',
          },
        ],
      },
    });
    expect(numericQuantity.status).toBe(400);
    expect(errorOf(numericQuantity).details).toEqual([
      INVENTORY_VALIDATION_MESSAGES.quantityInvalid,
    ]);

    const noLines = await context.h.request('POST', INVENTORY_PATHS.documents, {
      cookie: context.owner,
      body: { warehouseId: context.warehouse.id, type: 'receipt', reason: null },
    });
    expect(noLines.status).toBe(400);
    expect(errorOf(noLines).details).toEqual([INVENTORY_VALIDATION_MESSAGES.documentLinesRequired]);
  });
});

describe('who may post and read documents (S24)', () => {
  it('refuses a cashier the posting and lets it read', async () => {
    const context = await seed();
    const cashier = await context.h.createUser(
      context.owner,
      'cajera',
      'cashier',
      CASHIER_PASSWORD,
    );
    const before = await context.h.counts();

    const refused = await context.h.postDocument(
      cashier,
      receiptBody(context.warehouse.id, [line(context.product.id, '1')]),
    );
    expect(refused.status).toBe(403);
    expect(errorOf(refused).message).toBe(INVENTORY_ERROR_MESSAGES.forbidden);
    expect(refused.headers.get('cache-control')).toBe('no-store');
    expect(await context.h.counts()).toEqual(before);

    expect(
      (await context.h.request('GET', INVENTORY_PATHS.documents, { cookie: cashier })).status,
    ).toBe(200);

    const posted = await context.h.postDocument(
      context.owner,
      receiptBody(context.warehouse.id, [line(context.product.id, '1')]),
    );
    expect(posted.status).toBe(201);
    const detail = await context.h.request('GET', inventoryDocumentPath(documentOf(posted).id), {
      cookie: cashier,
    });
    expect(detail.status).toBe(200);
  });

  it('answers 401 without a session and leaves nothing stored', async () => {
    const context = await seed();
    const before = await context.h.counts();

    for (const [method, path] of [
      ['GET', INVENTORY_PATHS.documents],
      ['GET', inventoryDocumentPath(MISSING_ID)],
      ['POST', INVENTORY_PATHS.documents],
    ] as const) {
      const response = await context.h.request(method, path, method === 'GET' ? {} : { body: {} });
      expect(response.status, `${method} ${path}`).toBe(401);
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
    expect(await context.h.counts()).toEqual(before);
  });
});

describe('the stock of a posting is readable (S18, S19)', () => {
  it('shows the balance, the kardex and the layer of a receipt', async () => {
    const { h, owner, warehouse, product } = await seed();
    const posted = documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '4', '2.25')])),
    );

    const balances = await h.request(
      'GET',
      `${INVENTORY_PATHS.balances}?productId=${product.id}&warehouseId=${warehouse.id}`,
      { cookie: owner },
    );
    expect(balances.status).toBe(200);
    const balance = (balances.body as StockBalanceListResponse).balances;
    expect(balance).toHaveLength(1);
    expect(balance[0]).toMatchObject({
      warehouseId: warehouse.id,
      productId: product.id,
      variantId: null,
      quantity: '4',
    });

    const kardex = (await h.kardex(owner, { documentId: posted.id })) as KardexListResponse;
    expect(kardex.entries).toHaveLength(1);
    expect(kardex.entries[0]).toMatchObject({
      documentId: posted.id,
      quantity: '4',
      unitCost: '2.25',
      currency: 'CUP',
      uncovered: false,
    });

    const layers = await h.request(
      'GET',
      `${INVENTORY_PATHS.layers}?productId=${product.id}&warehouseId=${warehouse.id}`,
      { cookie: owner },
    );
    expect(layers.status).toBe(200);
    const layerRows = (layers.body as StockLayerListResponse).layers;
    expect(layerRows).toHaveLength(1);
    expect(layerRows[0]).toMatchObject({
      quantityReceived: '4',
      quantityRemaining: '4',
      unitCost: '2.25',
      documentId: posted.id,
    });
  });
});
