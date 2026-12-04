import {
  CATALOG_ERROR_MESSAGES,
  CATALOG_PATHS,
  IDENTITY_PATHS,
  catalogCategoryPath,
  catalogProductBarcodesPath,
  type ApiErrorEnvelope,
  type CategoryListResponse,
  type CategoryResponse,
  type ProductResponse,
  type UnitResponse,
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
 * The rules the database decides under concurrency (S8, S10, S11, S6).
 *
 * Three races are the ones that could corrupt the catalog if the uniqueness rule
 * lived in the use case instead of in an index:
 *
 * 1. two products created with the same SKU ignoring case — one winner, one 409;
 * 2. two barcodes created with the same code — one winner, one 409;
 * 3. two category moves that alone are legal but together would form a cycle —
 *    the moves take every category row of the business in `id` ascending order, so
 *    they serialise and the second one refuses with 409 instead of creating it.
 *
 * Each case asserts the loser's exact message and that the stored rows are the
 * ones the winner wrote, never both.
 */
const COOKIE_NAME = 'mipyme_session';
const OWNER_BODY = {
  businessName: 'Bodega La Esquina',
  ownerFullName: 'Ana Pérez',
  username: 'ana',
  password: 'frase segura 123',
};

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

function errorOf(response: HttpResponse): ApiErrorEnvelope['error'] {
  return (response.body as ApiErrorEnvelope).error;
}

async function createUnit(cookie: string, name: string, symbol: string): Promise<string> {
  const response = await request('POST', CATALOG_PATHS.units, {
    cookie,
    body: { name, symbol },
  });
  expect(response.status).toBe(201);
  return (response.body as UnitResponse).unit.id;
}

async function createCategory(
  cookie: string,
  name: string,
  parentId: string | null,
): Promise<string> {
  const response = await request('POST', CATALOG_PATHS.categories, {
    cookie,
    body: { name, parentId },
  });
  expect(response.status).toBe(201);
  return (response.body as CategoryResponse).category.id;
}

describe('concurrent creation (S8, S10, S11, S6)', () => {
  it('leaves exactly one product when two creations race on the same SKU ignoring case', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');

    const [first, second] = await Promise.all([
      request('POST', CATALOG_PATHS.products, {
        cookie: owner,
        body: {
          sku: 'REF-001',
          name: 'Café molido',
          categoryId: null,
          baseUnitId: unidad,
          type: 'stockable',
          soldByWeight: false,
        },
      }),
      request('POST', CATALOG_PATHS.products, {
        cookie: owner,
        body: {
          sku: 'ref-001',
          name: 'Otro café',
          categoryId: null,
          baseUnitId: unidad,
          type: 'stockable',
          soldByWeight: false,
        },
      }),
    ]);

    expect([first.status, second.status].sort()).toEqual([201, 409]);
    const loser = first.status === 409 ? first : second;
    expect(errorOf(loser).message).toBe(CATALOG_ERROR_MESSAGES.duplicateSku);
    expect(errorOf(loser).fieldErrors).toEqual([
      { field: 'sku', message: CATALOG_ERROR_MESSAGES.duplicateSku },
    ]);

    const rows = await target?.query<{ total: number }>(
      'select count(*)::int as total from catalog_product',
    );
    expect(rows?.rows[0]?.total).toBe(1);
  });

  it('leaves exactly one barcode when two creations race on the same code', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const product = await request('POST', CATALOG_PATHS.products, {
      cookie: owner,
      body: {
        sku: 'REF-001',
        name: 'Café molido',
        categoryId: null,
        baseUnitId: unidad,
        type: 'stockable',
        soldByWeight: false,
      },
    });
    const productId = (product.body as ProductResponse).product.id;

    const [first, second] = await Promise.all([
      request('POST', catalogProductBarcodesPath(productId), {
        cookie: owner,
        body: { code: '7501234567890', unitId: null },
      }),
      request('POST', catalogProductBarcodesPath(productId), {
        cookie: owner,
        body: { code: '7501234567890', unitId: null },
      }),
    ]);

    expect([first.status, second.status].sort()).toEqual([201, 409]);
    const loser = first.status === 409 ? first : second;
    expect(errorOf(loser).message).toBe(CATALOG_ERROR_MESSAGES.duplicateBarcode);

    const rows = await target?.query<{ total: number }>(
      'select count(*)::int as total from catalog_barcode',
    );
    expect(rows?.rows[0]?.total).toBe(1);
  });
});

describe('concurrent category moves (S8)', () => {
  it('never builds a cycle when two moves that alone are legal run at the same time', async () => {
    const owner = await setup();
    const a = await createCategory(owner, 'A', null);
    const b = await createCategory(owner, 'B', null);

    // Each move is legal on its own; together they would make A a child of B and
    // B a child of A. The lock of every category row in `id` order serialises them,
    // so the second one sees the first one committed and refuses the cycle.
    const [first, second] = await Promise.all([
      request('PATCH', catalogCategoryPath(a), {
        cookie: owner,
        body: { name: 'A', parentId: b },
      }),
      request('PATCH', catalogCategoryPath(b), {
        cookie: owner,
        body: { name: 'B', parentId: a },
      }),
    ]);

    expect([first.status, second.status].sort()).toEqual([200, 409]);
    const loser = first.status === 409 ? first : second;
    expect(errorOf(loser).message).toBe(CATALOG_ERROR_MESSAGES.categoryCycle);

    const tree = await request('GET', CATALOG_PATHS.categories, { cookie: owner });
    const categories = (tree.body as CategoryListResponse).categories;
    const children = categories.filter((category) => category.parentId !== null);
    // One of the two ended below the other, and exactly one root is left.
    expect(children).toHaveLength(1);
    expect(categories.filter((category) => category.parentId === null)).toHaveLength(1);
    expect([a, b]).toContain(children[0]?.id);
  });
});
