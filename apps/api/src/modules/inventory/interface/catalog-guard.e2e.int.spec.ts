import {
  CATALOG_ERROR_MESSAGES,
  INVENTORY_ERROR_MESSAGES,
  catalogProductPath,
  type ProductResponse,
} from '@mipyme-os/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MANAGER_PASSWORD,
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
 * The catalog guard of S23 over HTTP.
 *
 * The catalog declares the question ("does this product already hold stock?") as a port
 * and the inventory module answers it; the catalog never imports inventory. Once the
 * product has a stock balance row or a kardex row, the catalog refuses with `409` a
 * change of its base unit or turning `soldByWeight` from true to false, because either
 * would reinterpret the movements already stored. Everything else about the product stays
 * editable.
 *
 * The question is answered under a row lock so that the guard and a **first** movement of
 * the product serialise on the product row: the posting reads the facts of the product
 * `FOR SHARE` (so the fields it validates are the ones committed at lock time) and holds
 * that lock until it commits, while the edit takes the row `FOR UPDATE` **before** it asks
 * the port. An edit that wins the row lock sees any committed stock and is refused; a
 * posting that wins commits first and the edit then sees its kardex rows and is refused.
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
  const unidad = await h.createUnit(owner, 'Unidad', 'u');
  const caja = await h.createUnit(owner, 'Caja', 'cj');
  return { h, owner, branchId, warehouse, unidad, caja };
}

interface ProductBody {
  readonly sku: string;
  readonly name: string;
  readonly categoryId: null;
  readonly baseUnitId: string;
  readonly soldByWeight: boolean;
}

async function patchProduct(
  h: InventoryHarness,
  owner: string,
  productId: string,
  body: ProductBody,
) {
  return await h.request('PATCH', catalogProductPath(productId), { cookie: owner, body });
}

/** The product row as the catalog stores it now, read through its own endpoint. */
async function storedProduct(
  h: InventoryHarness,
  owner: string,
  productId: string,
): Promise<ProductResponse['product']> {
  const response = await h.request('GET', catalogProductPath(productId), { cookie: owner });
  expect(response.status).toBe(200);
  return (response.body as ProductResponse).product;
}

/** How many kardex rows the movement history holds for the product. */
async function kardexRowsOf(h: InventoryHarness, productId: string): Promise<number> {
  const result = await h.target.query<{ total: number }>(
    'select count(*)::int as total from inventory_kardex where product_id = $1',
    [productId],
  );
  return result.rows[0]?.total ?? 0;
}

/**
 * Waits until a session of this run is paused inside its write.
 *
 * `pg_sleep` in a trigger holds the transaction — and every lock it already took —
 * without doing anything, which is the window the races below need to be deterministic.
 */
async function waitForPaused(what: string): Promise<void> {
  const h = harness();
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    const rows = await h.target.query<{ total: number }>(
      `select count(*)::int as total
         from pg_stat_activity
        where datname = current_database()
          and wait_event_type = 'Timeout'
          and wait_event = 'PgSleep'`,
    );
    if ((rows.rows[0]?.total ?? 0) > 0) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`${what} nunca quedó detenida en su escritura`);
}

/** A trigger that parks the transaction in its write, for a whole test. */
async function pauseInsideWrite(
  h: InventoryHarness,
  input: {
    readonly name: string;
    readonly table: string;
    readonly timing: 'before insert' | 'before update';
  },
): Promise<void> {
  await h.target.query(`
    create function ${input.name}() returns trigger language plpgsql as $$
    begin
      perform pg_sleep(0.6);
      return new;
    end;
    $$;
    create trigger ${input.name} ${input.timing} on ${input.table}
    for each row execute function ${input.name}();
  `);
}

describe('the product guard once the product holds stock (S23)', () => {
  it('refuses the base unit and the weight rule but keeps the other fields editable', async () => {
    const { h, owner, warehouse, unidad, caja } = await seed();
    const product = await h.createProduct(owner, {
      sku: 'QUESO-001',
      name: 'Queso',
      baseUnitId: unidad,
      soldByWeight: true,
    });

    // Before any movement the catalog still edits the base unit as it always did.
    const beforeStock = await patchProduct(h, owner, product.id, {
      sku: 'QUESO-001',
      name: 'Queso',
      categoryId: null,
      baseUnitId: caja,
      soldByWeight: true,
    });
    expect(beforeStock.status).toBe(200);
    const moved = (beforeStock.body as ProductResponse).product;
    expect(moved.baseUnitId).toBe(caja);

    // A receipt of one box: the product now holds stock in its base unit.
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '1', '10')])),
    );

    const refusedUnit = await patchProduct(h, owner, product.id, {
      sku: 'QUESO-001',
      name: 'Queso',
      categoryId: null,
      baseUnitId: unidad,
      soldByWeight: true,
    });
    expect(refusedUnit.status).toBe(409);
    expect(errorOf(refusedUnit).message).toBe(CATALOG_ERROR_MESSAGES.productHasStock);
    expect(errorOf(refusedUnit).fieldErrors).toEqual([
      { field: 'baseUnitId', message: CATALOG_ERROR_MESSAGES.productHasStock },
    ]);

    const refusedWeight = await patchProduct(h, owner, product.id, {
      sku: 'QUESO-001',
      name: 'Queso',
      categoryId: null,
      baseUnitId: caja,
      soldByWeight: false,
    });
    expect(refusedWeight.status).toBe(409);
    expect(errorOf(refusedWeight).message).toBe(CATALOG_ERROR_MESSAGES.productHasStock);
    expect(errorOf(refusedWeight).fieldErrors).toEqual([
      { field: 'soldByWeight', message: CATALOG_ERROR_MESSAGES.productHasStock },
    ]);

    // An unrelated edit of the same by-weight product still goes through.
    const renamed = await patchProduct(h, owner, product.id, {
      sku: 'QUESO-001',
      name: 'Queso fresco',
      categoryId: null,
      baseUnitId: caja,
      soldByWeight: true,
    });
    expect(renamed.status).toBe(200);
    expect((renamed.body as ProductResponse).product).toMatchObject({
      name: 'Queso fresco',
      baseUnitId: caja,
      soldByWeight: true,
    });
  });

  it('keeps the guard after the stock was fully consumed', async () => {
    const { h, owner, warehouse, unidad, caja } = await seed();
    const product = await h.createProduct(owner, {
      sku: 'CAM-001',
      name: 'Camisa',
      baseUnitId: unidad,
    });
    documentOf(
      await h.postDocument(owner, receiptBody(warehouse.id, [line(product.id, '2', '10')])),
    );
    documentOf(await h.postDocument(owner, exitBody(warehouse.id, [exitLine(product.id, '2')])));

    const refused = await patchProduct(h, owner, product.id, {
      sku: 'CAM-001',
      name: 'Camisa',
      categoryId: null,
      baseUnitId: caja,
      soldByWeight: false,
    });
    expect(refused.status).toBe(409);
    expect(errorOf(refused).message).toBe(CATALOG_ERROR_MESSAGES.productHasStock);
  });
});

describe('a first receipt racing the frozen fields of the product (S23)', () => {
  it('never lets an edit change a base unit that a committed receipt did not see', async () => {
    const { h, owner, warehouse, unidad, caja } = await seed();
    // Two sessions on purpose: the posting and the edit of one user would serialise on
    // the actor row and never reach the product row.
    const manager = await h.createUser(owner, 'marta', 'admin', MANAGER_PASSWORD);

    for (let round = 1; round <= 20; round += 1) {
      const sku = `RACE-${round}`;
      const product = await h.createProduct(owner, {
        sku,
        name: `Producto ${round}`,
        baseUnitId: unidad,
      });

      let receiptResolvedAt = 0;
      let patchResolvedAt = 0;
      const receipt = h
        .postDocument(manager, receiptBody(warehouse.id, [line(product.id, '1', '10')]))
        .then((response) => {
          receiptResolvedAt = Date.now();
          return response;
        });
      const patch = patchProduct(h, owner, product.id, {
        sku,
        name: `Producto ${round}`,
        categoryId: null,
        baseUnitId: caja,
        soldByWeight: false,
      }).then((response) => {
        patchResolvedAt = Date.now();
        return response;
      });
      const [received, patched] = await Promise.all([receipt, patch]);

      // A first receipt of a stockable product in an active warehouse has no reason to
      // be refused, so every failure of this round is a failure of the round.
      expect(received.status).toBe(201);
      const stored = await storedProduct(h, owner, product.id);
      if (patched.status === 200) {
        // The edit went first: it was allowed because there was no stock yet, and the
        // receipt had to wait for the row and post in the new unit.
        expect(stored.baseUnitId).toBe(caja);
        expect(receiptResolvedAt).toBeGreaterThan(patchResolvedAt);
      } else {
        expect(patched.status).toBe(409);
        expect(errorOf(patched).message).toBe(CATALOG_ERROR_MESSAGES.productHasStock);
        expect(stored.baseUnitId).toBe(unidad);
      }
      expect(await kardexRowsOf(h, product.id)).toBe(1);
    }
  });

  it('makes the edit wait for a receipt that is already inside its transaction', async () => {
    const { h, owner, warehouse, unidad, caja } = await seed();
    const manager = await h.createUser(owner, 'marta', 'admin', MANAGER_PASSWORD);
    const product = await h.createProduct(owner, {
      sku: 'RACE-SLOW',
      name: 'Producto lento',
      baseUnitId: unidad,
    });
    // The receipt is held inside its transaction after it resolved the catalog facts and
    // before it names the balance rows, so the edit that starts meanwhile can only be
    // stopped by the product row it read.
    await pauseInsideWrite(h, {
      name: 'inventory_slow_counter_insert',
      table: 'inventory_document_counter',
      timing: 'before insert',
    });

    let receiptResolvedAt = 0;
    const receipt = h
      .postDocument(manager, receiptBody(warehouse.id, [line(product.id, '1', '10')]))
      .then((response) => {
        receiptResolvedAt = Date.now();
        return response;
      });
    await waitForPaused('la recepción');

    let patchResolvedAt = 0;
    const patch = patchProduct(h, owner, product.id, {
      sku: 'RACE-SLOW',
      name: 'Producto lento',
      categoryId: null,
      baseUnitId: caja,
      soldByWeight: false,
    }).then((response) => {
      patchResolvedAt = Date.now();
      return response;
    });

    const [received, patched] = await Promise.all([receipt, patch]);

    expect(received.status).toBe(201);
    // The edit waited for the receipt and then saw its kardex row: the base unit is
    // frozen. Without the product row lock it answered 200 and left stock recorded in a
    // unit the product no longer has.
    expect(patched.status).toBe(409);
    expect(errorOf(patched).message).toBe(CATALOG_ERROR_MESSAGES.productHasStock);
    expect(patchResolvedAt).toBeGreaterThan(receiptResolvedAt);
    expect((await storedProduct(h, owner, product.id)).baseUnitId).toBe(unidad);
  });

  it('refuses a fractional receipt that started before the product stopped selling by weight', async () => {
    const { h, owner, warehouse, unidad } = await seed();
    const manager = await h.createUser(owner, 'marta', 'admin', MANAGER_PASSWORD);
    const product = await h.createProduct(owner, {
      sku: 'PESO-1',
      name: 'Queso',
      baseUnitId: unidad,
      soldByWeight: true,
    });
    // The edit is held inside its write after its guard, so the receipt starts while the
    // weight rule it would validate is still uncommitted.
    await pauseInsideWrite(h, {
      name: 'catalog_slow_product_update',
      table: 'catalog_product',
      timing: 'before update',
    });

    const patch = patchProduct(h, owner, product.id, {
      sku: 'PESO-1',
      name: 'Queso',
      categoryId: null,
      baseUnitId: unidad,
      soldByWeight: false,
    });
    await waitForPaused('la edición del producto');

    const received = await h.postDocument(
      manager,
      receiptBody(warehouse.id, [line(product.id, '0.5', '10')]),
    );
    const patched = await patch;

    expect(patched.status).toBe(200);
    expect(received.status).toBe(400);
    expect(errorOf(received).details).toEqual([INVENTORY_ERROR_MESSAGES.invalidQuantity]);
    expect((await storedProduct(h, owner, product.id)).soldByWeight).toBe(false);
    expect(await kardexRowsOf(h, product.id)).toBe(0);
  });
});
