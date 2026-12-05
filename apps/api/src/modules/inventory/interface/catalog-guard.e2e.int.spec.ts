import {
  CATALOG_ERROR_MESSAGES,
  catalogProductPath,
  type ProductResponse,
} from '@mipyme-os/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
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
