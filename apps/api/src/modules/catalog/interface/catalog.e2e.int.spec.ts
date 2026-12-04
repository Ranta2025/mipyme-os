import {
  CATALOG_ERROR_MESSAGES,
  CATALOG_PATHS,
  CATALOG_VALIDATION_MESSAGES,
  IDENTITY_PATHS,
  catalogBarcodeLookupPath,
  catalogBarcodePath,
  catalogCategoryPath,
  catalogProductBarcodesPath,
  catalogProductPath,
  catalogUnitConversionsPath,
  catalogUnitPath,
  type ApiErrorEnvelope,
  type BarcodeListResponse,
  type BarcodeLookupResponse,
  type BarcodeResponse,
  type CategoryListResponse,
  type CategoryResponse,
  type ProductListResponse,
  type ProductResponse,
  type UnitConversionListResponse,
  type UnitConversionResponse,
  type UnitListResponse,
  type UnitResponse,
  type UserResponse,
} from '@mipyme-os/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  bootTestApp,
  getJson,
  testConfig,
  type HttpResponse,
  type TestApp,
} from '../../../platform/testing/app-harness.test-support';
import {
  type IntegrationDatabase,
  startIntegrationDatabase,
} from '../../../platform/testing/integration-database.test-support';

/**
 * The catalog core over real HTTP on a real PostgreSQL, with the limited
 * application role the integration harness provisions (S8-S12).
 *
 * The indexes and checks the use cases rely on are the server's: the sibling
 * category name ignoring case, the SKU ignoring case, the exact barcode code, the
 * unit pair and the append-only audit trail. Every rejection asserts the exact
 * Spanish message and that the stored data did not change.
 *
 * The cross-business 404 is proven by the use case tests over two businesses: one
 * install holds exactly one business (`business_single_install_unique`), so a
 * second one cannot be created here. What this suite proves is that an id that is
 * not a row of the session's business answers the same 404 as one that never
 * existed, which is what the client sees.
 */
const COOKIE_NAME = 'mipyme_session';
const OWNER_BODY = {
  businessName: 'Bodega La Esquina',
  ownerFullName: 'Ana Pérez',
  username: 'ana',
  password: 'frase segura 123',
};
const ADMIN_PASSWORD = 'clave admin 123';
const CASHIER_PASSWORD = 'clave cajera 123';
const WAREHOUSE_PASSWORD = 'clave almacen 123';
const MISSING_ID = '00000000-0000-4000-8000-000000000000';

let app: TestApp | undefined;
let target: IntegrationDatabase | undefined;

beforeEach(async () => {
  target = await startIntegrationDatabase();
  await target.migrate();
  app = await bootTestApp(
    testConfig({ databaseUrl: target.databaseUrl, loginMaxFailures: 100, logLevel: 'error' }),
  );
});

afterEach(async () => {
  await app?.close();
  await target?.close();
  app = undefined;
  target = undefined;
});

function baseUrl(): string {
  if (app === undefined) {
    throw new Error('la aplicación no está levantada');
  }
  return app.baseUrl;
}

async function request(
  method: string,
  path: string,
  options: { body?: unknown; cookie?: string } = {},
): Promise<HttpResponse> {
  return await getJson(`${baseUrl()}${path}`, {
    method,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    headers: {
      'content-type': 'application/json',
      ...(options.cookie === undefined ? {} : { cookie: options.cookie }),
    },
  });
}

function cookieOf(response: HttpResponse): string {
  const header = response.headers
    .getSetCookie()
    .find((candidate) => candidate.startsWith(`${COOKIE_NAME}=`));
  if (header === undefined) {
    throw new Error('la respuesta no trae la cookie de sesión');
  }
  return header.split(';')[0] ?? '';
}

async function setup(): Promise<string> {
  const response = await request('POST', IDENTITY_PATHS.setup, { body: OWNER_BODY });
  expect(response.status).toBe(201);
  return cookieOf(response);
}

async function loginAs(username: string, password: string): Promise<string> {
  const response = await request('POST', IDENTITY_PATHS.login, { body: { username, password } });
  expect(response.status).toBe(200);
  return cookieOf(response);
}

async function createUser(
  owner: string,
  body: {
    fullName: string;
    username: string;
    role: 'admin' | 'cashier' | 'warehouse';
    password: string;
  },
): Promise<UserResponse> {
  const response = await request('POST', IDENTITY_PATHS.users, { cookie: owner, body });
  expect(response.status).toBe(201);
  return response.body as UserResponse;
}

function errorOf(response: HttpResponse): ApiErrorEnvelope['error'] {
  return (response.body as ApiErrorEnvelope).error;
}

async function createCategory(
  cookie: string,
  name: string,
  parentId: string | null = null,
): Promise<CategoryResponse['category']> {
  const response = await request('POST', CATALOG_PATHS.categories, {
    cookie,
    body: { name, parentId },
  });
  expect(response.status).toBe(201);
  return (response.body as CategoryResponse).category;
}

async function createUnit(
  cookie: string,
  name: string,
  symbol: string,
): Promise<UnitResponse['unit']> {
  const response = await request('POST', CATALOG_PATHS.units, {
    cookie,
    body: { name, symbol },
  });
  expect(response.status).toBe(201);
  return (response.body as UnitResponse).unit;
}

async function createProduct(
  cookie: string,
  body: {
    sku: string;
    name: string;
    categoryId: string | null;
    baseUnitId: string;
    type?: 'stockable' | 'service' | 'combo';
    soldByWeight?: boolean;
  },
): Promise<ProductResponse['product']> {
  const response = await request('POST', CATALOG_PATHS.products, {
    cookie,
    body: { type: 'stockable', soldByWeight: false, ...body },
  });
  expect(response.status).toBe(201);
  return (response.body as ProductResponse).product;
}

async function counts(): Promise<{
  categories: number;
  units: number;
  conversions: number;
  products: number;
  barcodes: number;
  audit: number;
}> {
  const rows = await target?.query<{
    categories: number;
    units: number;
    conversions: number;
    products: number;
    barcodes: number;
    audit: number;
  }>(
    `select (select count(*)::int from catalog_category) as categories,
            (select count(*)::int from catalog_unit) as units,
            (select count(*)::int from catalog_unit_conversion) as conversions,
            (select count(*)::int from catalog_product) as products,
            (select count(*)::int from catalog_barcode) as barcodes,
            (select count(*)::int from catalog_audit_log) as audit`,
  );
  const row = rows?.rows[0];
  if (row === undefined) {
    throw new Error('no se pudo contar el catálogo');
  }
  return row;
}

async function auditRows(
  targetId: string,
): Promise<readonly { event: string; old_values: unknown; new_values: unknown }[]> {
  const rows = await target?.query<{ event: string; old_values: unknown; new_values: unknown }>(
    `select event, old_values, new_values
       from catalog_audit_log
      where target_id = $1
      order by occurred_at, event`,
    [targetId],
  );
  return rows?.rows ?? [];
}

describe('categories over HTTP (S8)', () => {
  it('creates the tree, lists it roots first and carries no-store on the read', async () => {
    const owner = await setup();
    const bebidas = await createCategory(owner, ' Bebidas ');
    const lacteos = await createCategory(owner, 'Lácteos');
    const jugos = await createCategory(owner, 'jugos', bebidas.id);

    const response = await request('GET', CATALOG_PATHS.categories, { cookie: owner });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect((response.body as CategoryListResponse).categories).toEqual([
      { id: bebidas.id, name: 'Bebidas', parentId: null, isActive: true },
      { id: jugos.id, name: 'jugos', parentId: bebidas.id, isActive: true },
      { id: lacteos.id, name: 'Lácteos', parentId: null, isActive: true },
    ]);
  });

  it('refuses a sibling name ignoring case with 409 next to the field', async () => {
    const owner = await setup();
    await createCategory(owner, 'Bebidas');
    const before = await counts();

    const response = await request('POST', CATALOG_PATHS.categories, {
      cookie: owner,
      body: { name: 'bebidas', parentId: null },
    });

    expect(response.status).toBe(409);
    expect(errorOf(response).message).toBe(CATALOG_ERROR_MESSAGES.duplicateCategoryName);
    expect(errorOf(response).fieldErrors).toEqual([
      { field: 'name', message: CATALOG_ERROR_MESSAGES.duplicateCategoryName },
    ]);
    expect(await counts()).toMatchObject({ categories: before.categories, audit: before.audit });
  });

  it('refuses a cycle with 409 and leaves the tree exactly as it was', async () => {
    const owner = await setup();
    const a = await createCategory(owner, 'A');
    const b = await createCategory(owner, 'B', a.id);
    const c = await createCategory(owner, 'C', b.id);
    const before = await target?.query(
      'select id, parent_id, name from catalog_category order by id',
    );

    const response = await request('PATCH', catalogCategoryPath(a.id), {
      cookie: owner,
      body: { name: 'A', parentId: c.id },
    });

    expect(response.status).toBe(409);
    expect(errorOf(response).message).toBe(CATALOG_ERROR_MESSAGES.categoryCycle);
    const after = await target?.query(
      'select id, parent_id, name from catalog_category order by id',
    );
    expect(after?.rows).toEqual(before?.rows);
  });

  it('renames and moves, then deactivates keeping the products of the category', async () => {
    const owner = await setup();
    const raiz = await createCategory(owner, 'Raíz');
    const destino = await createCategory(owner, 'Destino');
    const hija = await createCategory(owner, 'Hija', raiz.id);
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const product = await createProduct(owner, {
      sku: 'REF-1',
      name: 'Arroz',
      categoryId: hija.id,
      baseUnitId: unidad.id,
    });

    const renamed = await request('PATCH', catalogCategoryPath(hija.id), {
      cookie: owner,
      body: { name: 'Renombrada', parentId: destino.id },
    });
    expect(renamed.status).toBe(200);
    expect((renamed.body as CategoryResponse).category).toMatchObject({
      name: 'Renombrada',
      parentId: destino.id,
    });

    const deactivated = await request('POST', catalogCategoryPath(hija.id, 'deactivate'), {
      cookie: owner,
      body: {},
    });
    expect(deactivated.status).toBe(200);
    expect((deactivated.body as CategoryResponse).category.isActive).toBe(false);

    const productRead = await request('GET', catalogProductPath(product.id), { cookie: owner });
    expect(productRead.status).toBe(200);
    expect((productRead.body as ProductResponse).product.categoryId).toBe(hija.id);

    // The rename and the move share the instant of the request, so the trail is
    // read by event name within it; both rows are there, each with its values.
    const events = (await auditRows(hija.id)).map((row) => row.event).sort();
    expect(events).toEqual([
      'category_created',
      'category_deactivated',
      'category_moved',
      'category_renamed',
    ]);

    const reactivated = await request('POST', catalogCategoryPath(hija.id, 'reactivate'), {
      cookie: owner,
      body: {},
    });
    expect(reactivated.status).toBe(200);
  });

  it('answers an unknown or malformed category id as 404, changing nothing', async () => {
    const owner = await setup();
    await createCategory(owner, 'Bebidas');
    const before = await counts();

    for (const path of [catalogCategoryPath(MISSING_ID), catalogCategoryPath('no-es-un-id')]) {
      const response = await request('PATCH', path, {
        cookie: owner,
        body: { name: 'Otra', parentId: null },
      });
      expect(response.status).toBe(404);
      expect(errorOf(response).message).toBe(CATALOG_ERROR_MESSAGES.unknownCategory);
    }
    expect(await counts()).toMatchObject({ categories: before.categories, audit: before.audit });
  });
});

describe('units and conversions over HTTP (S9)', () => {
  it('creates units and a conversion with an exact decimal factor', async () => {
    const owner = await setup();
    const caja = await createUnit(owner, 'Caja', 'cj');
    const unidad = await createUnit(owner, 'Unidad', 'u');

    const response = await request('POST', catalogUnitConversionsPath(caja.id), {
      cookie: owner,
      body: { fromUnitId: caja.id, toUnitId: unidad.id, factor: '12.0000' },
    });

    expect(response.status).toBe(201);
    const conversion = (response.body as UnitConversionResponse).conversion;
    expect(conversion).toMatchObject({ fromUnitId: caja.id, toUnitId: unidad.id, factor: '12' });

    const list = await request('GET', catalogUnitConversionsPath(caja.id), { cookie: owner });
    expect(list.status).toBe(200);
    expect((list.body as UnitConversionListResponse).conversions).toHaveLength(1);
    expect(list.headers.get('cache-control')).toBe('no-store');

    const units = await request('GET', CATALOG_PATHS.units, { cookie: owner });
    expect((units.body as UnitListResponse).units.map((unit) => unit.name)).toEqual([
      'Caja',
      'Unidad',
    ]);
  });

  it('refuses a repeated pair and a factor that is not greater than zero', async () => {
    const owner = await setup();
    const caja = await createUnit(owner, 'Caja', 'cj');
    const unidad = await createUnit(owner, 'Unidad', 'u');
    await request('POST', catalogUnitConversionsPath(caja.id), {
      cookie: owner,
      body: { fromUnitId: caja.id, toUnitId: unidad.id, factor: '12' },
    });
    const before = await counts();

    const repeated = await request('POST', catalogUnitConversionsPath(caja.id), {
      cookie: owner,
      body: { fromUnitId: caja.id, toUnitId: unidad.id, factor: '10' },
    });
    expect(repeated.status).toBe(409);

    const zero = await request('POST', catalogUnitConversionsPath(caja.id), {
      cookie: owner,
      body: { fromUnitId: caja.id, toUnitId: unidad.id, factor: '0' },
    });
    expect(zero.status).toBe(400);
    expect(errorOf(zero).fieldErrors).toEqual([
      { field: 'factor', message: CATALOG_VALIDATION_MESSAGES.conversionFactorInvalid },
    ]);

    const number = await request('POST', catalogUnitConversionsPath(caja.id), {
      cookie: owner,
      body: { fromUnitId: caja.id, toUnitId: unidad.id, factor: 12 },
    });
    expect(number.status).toBe(400);

    expect(await counts()).toMatchObject({
      conversions: before.conversions,
      audit: before.audit,
    });
  });

  it('freezes a factor a product already uses and lets an unused one change', async () => {
    const owner = await setup();
    const caja = await createUnit(owner, 'Caja', 'cj');
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const libre = await createUnit(owner, 'Libre', 'lb');

    const used = await request('POST', catalogUnitConversionsPath(caja.id), {
      cookie: owner,
      body: { fromUnitId: caja.id, toUnitId: unidad.id, factor: '12' },
    });
    const usedId = (used.body as UnitConversionResponse).conversion.id;
    const free = await request('POST', catalogUnitConversionsPath(caja.id), {
      cookie: owner,
      body: { fromUnitId: caja.id, toUnitId: libre.id, factor: '3' },
    });
    const freeId = (free.body as UnitConversionResponse).conversion.id;

    const changed = await request('PATCH', `${catalogUnitConversionsPath(caja.id)}/${freeId}`, {
      cookie: owner,
      body: { factor: '2.5' },
    });
    expect(changed.status).toBe(200);
    expect((changed.body as UnitConversionResponse).conversion.factor).toBe('2.5');

    await createProduct(owner, {
      sku: 'REF-1',
      name: 'Arroz',
      categoryId: null,
      baseUnitId: unidad.id,
    });
    const before = await counts();

    const frozen = await request('PATCH', `${catalogUnitConversionsPath(caja.id)}/${usedId}`, {
      cookie: owner,
      body: { factor: '10' },
    });
    expect(frozen.status).toBe(409);
    expect(errorOf(frozen).message).toBe(CATALOG_ERROR_MESSAGES.conversionInUse);
    expect(await counts()).toMatchObject({ conversions: before.conversions, audit: before.audit });

    // Repeating the stored factor (`12.00000000` in the column) is not a change:
    // no 409 for the in-use pair, no update and no audit row (S9, S12).
    const repeated = await request('PATCH', `${catalogUnitConversionsPath(caja.id)}/${usedId}`, {
      cookie: owner,
      body: { factor: '12' },
    });
    expect(repeated.status).toBe(200);
    expect((repeated.body as UnitConversionResponse).conversion.factor).toBe('12');
    expect(await counts()).toMatchObject({ conversions: before.conversions, audit: before.audit });

    const stored = await target?.query<{ factor: string }>(
      'select factor::text from catalog_unit_conversion where id = $1',
      [usedId],
    );
    expect(stored?.rows[0]?.factor).toBe('12.00000000');
  });

  it('answers a unit of the wrong business scope (unknown id) with 404', async () => {
    const owner = await setup();
    const caja = await createUnit(owner, 'Caja', 'cj');

    const response = await request('POST', catalogUnitConversionsPath(caja.id), {
      cookie: owner,
      body: { fromUnitId: caja.id, toUnitId: MISSING_ID, factor: '12' },
    });

    expect(response.status).toBe(404);
    expect(errorOf(response).message).toBe(CATALOG_ERROR_MESSAGES.unknownUnit);
    expect((await counts()).conversions).toBe(0);
  });

  it('deactivates and reactivates a unit without deleting it', async () => {
    const owner = await setup();
    const caja = await createUnit(owner, 'Caja', 'cj');

    const off = await request('POST', catalogUnitPath(caja.id, 'deactivate'), {
      cookie: owner,
      body: {},
    });
    expect(off.status).toBe(200);
    expect((off.body as UnitResponse).unit.isActive).toBe(false);

    const on = await request('POST', catalogUnitPath(caja.id, 'reactivate'), {
      cookie: owner,
      body: {},
    });
    expect(on.status).toBe(200);
    expect((on.body as UnitResponse).unit.isActive).toBe(true);
    expect((await counts()).units).toBe(1);
  });
});

describe('products over HTTP (S10)', () => {
  it('creates a product with its category and base unit and audits the new state', async () => {
    const owner = await setup();
    const category = await createCategory(owner, 'Bebidas');
    const unidad = await createUnit(owner, 'Unidad', 'u');

    const product = await createProduct(owner, {
      sku: ' REF-001 ',
      name: ' Café molido ',
      categoryId: category.id,
      baseUnitId: unidad.id,
      soldByWeight: true,
    });

    expect(product).toMatchObject({
      sku: 'REF-001',
      name: 'Café molido',
      categoryId: category.id,
      baseUnitId: unidad.id,
      baseUnit: { id: unidad.id, name: 'Unidad', symbol: 'u' },
      type: 'stockable',
      trackingMode: 'none',
      soldByWeight: true,
      isActive: true,
    });
    expect(await auditRows(product.id)).toEqual([
      {
        event: 'product_created',
        old_values: null,
        new_values: {
          sku: 'REF-001',
          name: 'Café molido',
          categoryId: category.id,
          baseUnitId: unidad.id,
          type: 'stockable',
          trackingMode: 'none',
          soldByWeight: true,
        },
      },
    ]);
  });

  it('refuses a duplicate SKU ignoring case with 409 next to the field', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');
    await createProduct(owner, {
      sku: 'REF-001',
      name: 'Café molido',
      categoryId: null,
      baseUnitId: unidad.id,
    });
    const before = await counts();

    const response = await request('POST', CATALOG_PATHS.products, {
      cookie: owner,
      body: {
        sku: 'ref-001',
        name: 'Otro café',
        categoryId: null,
        baseUnitId: unidad.id,
        type: 'stockable',
        soldByWeight: false,
      },
    });

    expect(response.status).toBe(409);
    expect(errorOf(response).message).toBe(CATALOG_ERROR_MESSAGES.duplicateSku);
    expect(errorOf(response).fieldErrors).toEqual([
      { field: 'sku', message: CATALOG_ERROR_MESSAGES.duplicateSku },
    ]);
    expect(await counts()).toMatchObject({ products: before.products, audit: before.audit });
  });

  it('lists ordered by name and pages with the cursor of the contract', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');
    for (const [sku, name] of [
      ['REF-3', 'Café'],
      ['REF-1', 'arroz'],
      ['REF-2', 'Banano'],
    ] as const) {
      await createProduct(owner, { sku, name, categoryId: null, baseUnitId: unidad.id });
    }

    const first = await request('GET', `${CATALOG_PATHS.products}?limit=2`, { cookie: owner });
    expect(first.status).toBe(200);
    const firstPage = first.body as ProductListResponse;
    expect(firstPage.products.map((product) => product.name)).toEqual(['arroz', 'Banano']);
    expect(firstPage.nextCursor).not.toBeNull();

    const second = await request(
      'GET',
      `${CATALOG_PATHS.products}?limit=2&cursor=${encodeURIComponent(firstPage.nextCursor ?? '')}`,
      { cookie: owner },
    );
    expect((second.body as ProductListResponse).products.map((product) => product.name)).toEqual([
      'Café',
    ]);

    // An unreadable cursor is a bad request, not an empty page.
    const broken = await request('GET', `${CATALOG_PATHS.products}?cursor=basura`, {
      cookie: owner,
    });
    expect(broken.status).toBe(400);
  });

  it('edits, deactivates and reactivates a product, which is never deleted', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const caja = await createUnit(owner, 'Caja', 'cj');
    const product = await createProduct(owner, {
      sku: 'REF-1',
      name: 'Arroz',
      categoryId: null,
      baseUnitId: unidad.id,
    });

    const edited = await request('PATCH', catalogProductPath(product.id), {
      cookie: owner,
      body: {
        sku: 'REF-1',
        name: 'Arroz premium',
        categoryId: null,
        baseUnitId: caja.id,
        soldByWeight: true,
      },
    });
    expect(edited.status).toBe(200);
    expect((edited.body as ProductResponse).product).toMatchObject({
      name: 'Arroz premium',
      baseUnitId: caja.id,
      soldByWeight: true,
    });
    expect(await auditRows(product.id)).toContainEqual({
      event: 'product_updated',
      old_values: { name: 'Arroz', baseUnitId: unidad.id, soldByWeight: false },
      new_values: { name: 'Arroz premium', baseUnitId: caja.id, soldByWeight: true },
    });

    const off = await request('POST', catalogProductPath(product.id, 'deactivate'), {
      cookie: owner,
      body: {},
    });
    expect(off.status).toBe(200);
    expect((off.body as ProductResponse).product.isActive).toBe(false);
    expect((await counts()).products).toBe(1);

    const on = await request('POST', catalogProductPath(product.id, 'reactivate'), {
      cookie: owner,
      body: {},
    });
    expect((on.body as ProductResponse).product.isActive).toBe(true);
  });

  it('answers an unknown product with 404 and creates a service tracked as none (S14, S29)', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');

    const missing = await request('GET', catalogProductPath(MISSING_ID), { cookie: owner });
    expect(missing.status).toBe(404);
    expect(errorOf(missing).message).toBe(CATALOG_ERROR_MESSAGES.unknownProduct);

    // C1 refused `service` because the kind was not stored yet. T11 lifts that:
    // the kind is stored at creation and a service is always tracked as `none`.
    const service = await request('POST', CATALOG_PATHS.products, {
      cookie: owner,
      body: {
        sku: 'REF-1',
        name: 'Corte',
        categoryId: null,
        baseUnitId: unidad.id,
        type: 'service',
        soldByWeight: false,
      },
    });
    expect(service.status).toBe(201);
    expect((service.body as ProductResponse).product).toMatchObject({
      type: 'service',
      trackingMode: 'none',
    });
    expect((await counts()).products).toBe(1);

    const unknownKind = await request('POST', CATALOG_PATHS.products, {
      cookie: owner,
      body: {
        sku: 'REF-2',
        name: 'Otro',
        categoryId: null,
        baseUnitId: unidad.id,
        type: 'bundle',
        soldByWeight: false,
      },
    });
    expect(unknownKind.status).toBe(400);
    expect(errorOf(unknownKind).fieldErrors).toEqual([
      { field: 'type', message: CATALOG_VALIDATION_MESSAGES.productTypeInvalid },
    ]);
    expect((await counts()).products).toBe(1);
  });
});

describe('the tracking mode of a product over HTTP (S29)', () => {
  it('refuses lot or serial on a service or a combo and stores nothing', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const before = await counts();

    for (const type of ['service', 'combo'] as const) {
      for (const trackingMode of ['lot', 'serial'] as const) {
        const response = await request('POST', CATALOG_PATHS.products, {
          cookie: owner,
          body: {
            sku: `REF-${type}-${trackingMode}`,
            name: `Producto ${type}`,
            categoryId: null,
            baseUnitId: unidad.id,
            type,
            soldByWeight: false,
            trackingMode,
          },
        });
        expect(response.status, `${type}/${trackingMode}`).toBe(400);
        expect(errorOf(response).code).toBe('VALIDATION_ERROR');
        expect(errorOf(response).details).toEqual([CATALOG_ERROR_MESSAGES.serviceWithTrackingMode]);
        expect(errorOf(response).fieldErrors).toEqual([
          { field: 'trackingMode', message: CATALOG_ERROR_MESSAGES.serviceWithTrackingMode },
        ]);
      }
    }
    expect((await counts()).products).toBe(before.products);
    expect((await counts()).audit).toBe(before.audit);

    // A stockable product accepts the field and stores it as sent (S29).
    const stockable = await request('POST', CATALOG_PATHS.products, {
      cookie: owner,
      body: {
        sku: 'REF-LOT',
        name: 'Arroz',
        categoryId: null,
        baseUnitId: unidad.id,
        type: 'stockable',
        soldByWeight: false,
        trackingMode: 'lot',
      },
    });
    expect(stockable.status).toBe(201);
    expect((stockable.body as ProductResponse).product).toMatchObject({ trackingMode: 'lot' });
  });
});

describe('barcodes over HTTP (S11)', () => {
  it('adds a box code, looks it up and answers the product with the unit it stands for', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const caja = await createUnit(owner, 'Caja', 'cj');
    const product = await createProduct(owner, {
      sku: 'REF-1',
      name: 'Arroz',
      categoryId: null,
      baseUnitId: unidad.id,
    });

    const added = await request('POST', catalogProductBarcodesPath(product.id), {
      cookie: owner,
      body: { code: '7501234567890', unitId: caja.id },
    });
    expect(added.status).toBe(201);
    const barcode = (added.body as BarcodeResponse).barcode;
    expect(barcode).toMatchObject({
      code: '7501234567890',
      productId: product.id,
      unitId: caja.id,
    });

    const lookup = await request('GET', catalogBarcodeLookupPath('7501234567890'), {
      cookie: owner,
    });
    expect(lookup.status).toBe(200);
    expect(lookup.headers.get('cache-control')).toBe('no-store');
    expect((lookup.body as BarcodeLookupResponse).product).toMatchObject({ id: product.id });
    expect((lookup.body as BarcodeLookupResponse).unit).toMatchObject({ id: caja.id });

    const list = await request('GET', catalogProductBarcodesPath(product.id), { cookie: owner });
    expect((list.body as BarcodeListResponse).barcodes).toHaveLength(1);

    const one = await request('GET', catalogBarcodePath(barcode.id), { cookie: owner });
    expect(one.status).toBe(200);
  });

  it('refuses a repeated code with 409 and keeps one row', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const product = await createProduct(owner, {
      sku: 'REF-1',
      name: 'Arroz',
      categoryId: null,
      baseUnitId: unidad.id,
    });
    await request('POST', catalogProductBarcodesPath(product.id), {
      cookie: owner,
      body: { code: '7501234567890', unitId: null },
    });
    const before = await counts();

    const response = await request('POST', catalogProductBarcodesPath(product.id), {
      cookie: owner,
      body: { code: '7501234567890', unitId: null },
    });

    expect(response.status).toBe(409);
    expect(errorOf(response).message).toBe(CATALOG_ERROR_MESSAGES.duplicateBarcode);
    expect(errorOf(response).fieldErrors).toEqual([
      { field: 'code', message: CATALOG_ERROR_MESSAGES.duplicateBarcode },
    ]);
    expect(await counts()).toMatchObject({ barcodes: before.barcodes, audit: before.audit });
  });

  it('deactivates a code so the lookup stops finding it, and audits the change', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const product = await createProduct(owner, {
      sku: 'REF-1',
      name: 'Arroz',
      categoryId: null,
      baseUnitId: unidad.id,
    });
    const added = await request('POST', catalogProductBarcodesPath(product.id), {
      cookie: owner,
      body: { code: '7501234567890', unitId: null },
    });
    const barcode = (added.body as BarcodeResponse).barcode;

    const deactivated = await request('POST', catalogBarcodePath(barcode.id, 'deactivate'), {
      cookie: owner,
      body: {},
    });
    expect(deactivated.status).toBe(200);
    expect((deactivated.body as BarcodeResponse).barcode.isActive).toBe(false);

    const lookup = await request('GET', catalogBarcodeLookupPath('7501234567890'), {
      cookie: owner,
    });
    expect(lookup.status).toBe(404);
    expect(errorOf(lookup).message).toBe(CATALOG_ERROR_MESSAGES.unknownBarcode);

    expect(await auditRows(barcode.id)).toContainEqual({
      event: 'barcode_deactivated',
      old_values: { isActive: true },
      new_values: { isActive: false },
    });

    // The lookup needs a code: an empty query is a rejected body, not a scan.
    const empty = await request('GET', `${CATALOG_PATHS.barcodeLookup}?code=`, { cookie: owner });
    expect(empty.status).toBe(400);
  });
});

describe('barcode units of a service or a combo (S29)', () => {
  it('accepts only null or the base unit and refuses a box code, storing nothing', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const caja = await createUnit(owner, 'Caja', 'cj');
    const service = await createProduct(owner, {
      sku: 'SRV-1',
      name: 'Corte de pelo',
      categoryId: null,
      baseUnitId: unidad.id,
      type: 'service',
    });
    const combo = await createProduct(owner, {
      sku: 'COMBO-1',
      name: 'Combo desayuno',
      categoryId: null,
      baseUnitId: unidad.id,
      type: 'combo',
    });
    const before = await counts();

    for (const product of [service, combo]) {
      const refused = await request('POST', catalogProductBarcodesPath(product.id), {
        cookie: owner,
        body: { code: `CAJA-${product.sku}`, unitId: caja.id },
      });
      expect(refused.status, product.sku).toBe(400);
      expect(errorOf(refused).code).toBe('VALIDATION_ERROR');
      expect(errorOf(refused).details).toEqual([CATALOG_ERROR_MESSAGES.barcodeUnitNotAllowed]);
      expect(errorOf(refused).fieldErrors).toEqual([
        { field: 'unitId', message: CATALOG_ERROR_MESSAGES.barcodeUnitNotAllowed },
      ]);
    }
    expect((await counts()).barcodes).toBe(before.barcodes);

    const base = await request('POST', catalogProductBarcodesPath(service.id), {
      cookie: owner,
      body: { code: 'SRV-BASE', unitId: unidad.id },
    });
    expect(base.status).toBe(201);
    expect((base.body as BarcodeResponse).barcode.unitId).toBe(unidad.id);

    const plain = await request('POST', catalogProductBarcodesPath(service.id), {
      cookie: owner,
      body: { code: 'SRV-NULO', unitId: null },
    });
    expect(plain.status).toBe(201);
    expect((plain.body as BarcodeResponse).barcode.unitId).toBeNull();
  });
});

describe('permissions of the catalog surface (S12)', () => {
  it('answers 401 without a session on every catalog read and write', async () => {
    for (const path of [
      CATALOG_PATHS.categories,
      CATALOG_PATHS.units,
      CATALOG_PATHS.products,
      `${CATALOG_PATHS.barcodeLookup}?code=ABC`,
    ]) {
      const read = await request('GET', path);
      expect(read.status, path).toBe(401);
    }
    const write = await request('POST', CATALOG_PATHS.categories, {
      body: { name: 'Bebidas', parentId: null },
    });
    expect(write.status).toBe(401);
    expect((await counts()).categories).toBe(0);
  });

  it('lets every role read and refuses the write to a cashier and a warehouse', async () => {
    const owner = await setup();
    const category = await createCategory(owner, 'Bebidas');
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const product = await createProduct(owner, {
      sku: 'REF-1',
      name: 'Arroz',
      categoryId: category.id,
      baseUnitId: unidad.id,
    });
    const barcode = await request('POST', catalogProductBarcodesPath(product.id), {
      cookie: owner,
      body: { code: '7501234567890', unitId: null },
    });
    expect(barcode.status).toBe(201);

    const admin = await createUser(owner, {
      fullName: 'Ariel Admin',
      username: 'ariel',
      role: 'admin',
      password: ADMIN_PASSWORD,
    });
    expect(admin.user.role).toBe('admin');
    await createUser(owner, {
      fullName: 'Carla Caja',
      username: 'carla',
      role: 'cashier',
      password: CASHIER_PASSWORD,
    });
    await createUser(owner, {
      fullName: 'Wences Almacén',
      username: 'wences',
      role: 'warehouse',
      password: WAREHOUSE_PASSWORD,
    });

    const adminCookie = await loginAs('ariel', ADMIN_PASSWORD);
    const cashierCookie = await loginAs('carla', CASHIER_PASSWORD);
    const warehouseCookie = await loginAs('wences', WAREHOUSE_PASSWORD);

    for (const [role, cookie] of [
      ['admin', adminCookie],
      ['cashier', cashierCookie],
      ['warehouse', warehouseCookie],
    ] as const) {
      for (const path of [
        CATALOG_PATHS.categories,
        CATALOG_PATHS.units,
        CATALOG_PATHS.products,
        catalogProductBarcodesPath(product.id),
      ]) {
        const read = await request('GET', path, { cookie });
        expect(read.status, `${role} ${path}`).toBe(200);
      }
      const lookup = await request('GET', catalogBarcodeLookupPath('7501234567890'), { cookie });
      expect(lookup.status, role).toBe(200);
    }

    const before = await counts();
    for (const [role, cookie] of [
      ['cashier', cashierCookie],
      ['warehouse', warehouseCookie],
    ] as const) {
      const writes = [
        await request('POST', CATALOG_PATHS.categories, {
          cookie,
          body: { name: 'Otra', parentId: null },
        }),
        await request('POST', CATALOG_PATHS.units, {
          cookie,
          body: { name: 'Otra', symbol: 'o' },
        }),
        await request('POST', CATALOG_PATHS.products, {
          cookie,
          body: {
            sku: 'REF-2',
            name: 'Otro',
            categoryId: null,
            baseUnitId: unidad.id,
            type: 'stockable',
            soldByWeight: false,
          },
        }),
        await request('POST', catalogProductPath(product.id, 'deactivate'), {
          cookie,
          body: {},
        }),
        await request('POST', catalogProductBarcodesPath(product.id), {
          cookie,
          body: { code: '7509999999999', unitId: null },
        }),
      ];
      for (const write of writes) {
        expect(write.status, role).toBe(403);
        expect(errorOf(write).code).toBe('FORBIDDEN');
        expect(errorOf(write).message).toBe(CATALOG_ERROR_MESSAGES.forbidden);
      }
    }

    expect(await counts()).toEqual(before);
  });

  it('answers 403 and writes no audit row for a role without manageCatalog', async () => {
    const owner = await setup();
    await createUser(owner, {
      fullName: 'Carla Caja',
      username: 'carla',
      role: 'cashier',
      password: CASHIER_PASSWORD,
    });
    const cashierCookie = await loginAs('carla', CASHIER_PASSWORD);
    const before = await counts();

    const response = await request('POST', CATALOG_PATHS.units, {
      cookie: cashierCookie,
      body: { name: 'Caja', symbol: 'cj' },
    });

    expect(response.status).toBe(403);
    expect(errorOf(response).message).toBe(CATALOG_ERROR_MESSAGES.forbidden);
    expect(await counts()).toMatchObject({ units: before.units, audit: before.audit });
  });
});
