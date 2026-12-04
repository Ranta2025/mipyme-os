import {
  API_V1_BASE_PATH,
  CATALOG_ERROR_MESSAGES,
  CATALOG_PATHS,
  IDENTITY_PATHS,
  catalogCategoryPath,
  catalogProductBarcodesPath,
  catalogUnitConversionsPath,
  type ApiErrorEnvelope,
  type CategoryListResponse,
  type CategoryResponse,
  type ProductResponse,
  type UnitConversionResponse,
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
 * The rules the database decides under concurrency (S8, S9, S10, S11, S6).
 *
 * The races that could corrupt the catalog if the rule lived in the use case
 * instead of in an index or a lock:
 *
 * 1. two products created with the same SKU ignoring case — one winner, one 409;
 * 2. two barcodes created with the same code — one winner, one 409;
 * 3. two category moves that alone are legal but together would form a cycle —
 *    the moves take every category row of the business in `id` ascending order, so
 *    they serialise and the second one refuses with 409 instead of creating it;
 * 4. a factor update against a manager creating a product or barcode that uses the
 *    pair — the factor update takes the two unit rows `update` and the reference
 *    takes its unit `share` first, so the factor cannot change after the reference
 *    committed (S9).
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

/** A second manager of the same business: its own actor row, so their writes race. */
async function createManager(owner: string): Promise<string> {
  const created = await request('POST', IDENTITY_PATHS.users, {
    cookie: owner,
    body: {
      fullName: 'Marta Gómez',
      username: 'marta',
      role: 'admin',
      password: 'clave gerente 123',
    },
  });
  expect(created.status).toBe(201);
  const login = await request('POST', IDENTITY_PATHS.login, {
    body: { username: 'marta', password: 'clave gerente 123' },
  });
  expect(login.status).toBe(200);
  return cookieOf(login);
}

/** Waits until the factor update is inside its write, the window of the race. */
async function waitForPausedFactorUpdate(): Promise<void> {
  if (target === undefined) {
    throw new Error('la base de datos de la prueba no está levantada');
  }
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    const rows = await target.query<{ total: number }>(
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
  throw new Error('la actualización del factor nunca quedó detenida en su escritura');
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

describe('concurrent factor update and unit reference (S9)', () => {
  it('never changes the factor after a product referencing the pair committed', async () => {
    const owner = await setup();
    const manager = await createManager(owner);
    const caja = await createUnit(owner, 'Caja', 'cj');
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const created = await request('POST', catalogUnitConversionsPath(caja), {
      cookie: owner,
      body: { fromUnitId: caja, toUnitId: unidad, factor: '12' },
    });
    expect(created.status).toBe(201);
    const conversionId = (created.body as UnitConversionResponse).conversion.id;

    // The window of the finding: the factor update has passed its in-use check
    // and is about to write. A trigger holds it there, so a reference created by
    // another manager can commit in between.
    await target?.query(`
      create function catalog_slow_factor_update() returns trigger language plpgsql as $$
      begin
        perform pg_sleep(0.6);
        return new;
      end;
      $$;
      create trigger catalog_slow_factor_update before update on catalog_unit_conversion
      for each row execute function catalog_slow_factor_update();
    `);

    let factorResolvedAt = 0;
    const factorUpdate = request('PATCH', `${catalogUnitConversionsPath(caja)}/${conversionId}`, {
      cookie: owner,
      body: { factor: '10' },
    }).then((response) => {
      factorResolvedAt = Date.now();
      return response;
    });
    await waitForPausedFactorUpdate();

    let productResolvedAt = 0;
    const productCreation = request('POST', CATALOG_PATHS.products, {
      cookie: manager,
      body: {
        sku: 'REF-1',
        name: 'Arroz',
        categoryId: null,
        baseUnitId: unidad,
        type: 'stockable',
        soldByWeight: false,
      },
    }).then((response) => {
      productResolvedAt = Date.now();
      return response;
    });

    const product = await productCreation;
    const factor = await factorUpdate;

    expect(product.status).toBe(201);
    expect(factor.status).toBe(200);
    // A reference that committed before the change made the update answer 409;
    // the update answered 200, so the reference had to wait behind it.
    expect(productResolvedAt).toBeGreaterThan(factorResolvedAt);
    const stored = await target?.query<{ factor: string }>(
      'select factor::text as factor from catalog_unit_conversion where id = $1',
      [conversionId],
    );
    expect(stored?.rows[0]?.factor).toBe('10.00000000');
  });

  it('serialises the factor update and the reference creation over repeated rounds', async () => {
    const owner = await setup();
    const manager = await createManager(owner);
    const ROUNDS = 5;
    for (let round = 1; round <= ROUNDS; round += 1) {
      const from = await createUnit(owner, `Caja ${round}`, `c${round}`);
      const to = await createUnit(owner, `Unidad ${round}`, `u${round}`);
      const created = await request('POST', catalogUnitConversionsPath(from), {
        cookie: owner,
        body: { fromUnitId: from, toUnitId: to, factor: '12' },
      });
      expect(created.status).toBe(201);
      const conversionId = (created.body as UnitConversionResponse).conversion.id;
      const factor = String(round + 1);

      const [changed, product] = await Promise.all([
        request('PATCH', `${catalogUnitConversionsPath(from)}/${conversionId}`, {
          cookie: owner,
          body: { factor },
        }),
        request('POST', CATALOG_PATHS.products, {
          cookie: manager,
          body: {
            sku: `REF-${round}`,
            name: `Arroz ${round}`,
            categoryId: null,
            baseUnitId: to,
            type: 'stockable',
            soldByWeight: false,
          },
        }),
      ]);

      expect(product.status).toBe(201);
      // The pair is new each round, so the update either won the unit rows or
      // found the product it just created: never a 500 nor a half state.
      expect([200, 409]).toContain(changed.status);
      const stored = await target?.query<{ factor: string }>(
        'select factor::text as factor from catalog_unit_conversion where id = $1',
        [conversionId],
      );
      expect(stored?.rows[0]?.factor).toBe(
        changed.status === 200 ? `${factor}.00000000` : '12.00000000',
      );
    }
  });
});

/** The variants of one product (S30); the contract has no path helper for them. */
function productVariantsPath(productId: string): string {
  return `${API_V1_BASE_PATH}/catalog/products/${encodeURIComponent(productId)}/variants`;
}

describe('concurrent creation over the shared SKU namespace (S30)', () => {
  it('leaves exactly one winner between a product and a variant with the same SKU', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const host = await request('POST', CATALOG_PATHS.products, {
      cookie: owner,
      body: {
        sku: 'CAM-001',
        name: 'Camisa',
        categoryId: null,
        baseUnitId: unidad,
        type: 'stockable',
        soldByWeight: false,
      },
    });
    expect(host.status).toBe(201);
    const hostId = (host.body as ProductResponse).product.id;

    // The trigger of migration 0007 takes the same advisory lock for both
    // writers of one (business, sku), so they serialise and one of them loses.
    const [product, variant] = await Promise.all([
      request('POST', CATALOG_PATHS.products, {
        cookie: owner,
        body: {
          sku: 'REF-RACE',
          name: 'Producto',
          categoryId: null,
          baseUnitId: unidad,
          type: 'stockable',
          soldByWeight: false,
        },
      }),
      request('POST', productVariantsPath(hostId), {
        cookie: owner,
        body: { sku: 'ref-race', name: 'L', attributes: { Talla: 'L' } },
      }),
    ]);

    expect([product.status, variant.status].sort()).toEqual([201, 409]);
    const loser = product.status === 409 ? product : variant;
    expect(errorOf(loser).message).toBe(CATALOG_ERROR_MESSAGES.duplicateSku);
    expect(errorOf(loser).fieldErrors).toEqual([
      { field: 'sku', message: CATALOG_ERROR_MESSAGES.duplicateSku },
    ]);

    const rows = await target?.query<{ total: number }>(
      `select ((select count(*) from catalog_product where lower(sku) = 'ref-race')
             + (select count(*) from catalog_variant where lower(sku) = 'ref-race'))::int as total`,
    );
    expect(rows?.rows[0]?.total).toBe(1);
  });
});

describe('concurrent creation of the same variant combination (S30)', () => {
  it('leaves exactly one variant of that combination', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const product = await request('POST', CATALOG_PATHS.products, {
      cookie: owner,
      body: {
        sku: 'CAM-001',
        name: 'Camisa',
        categoryId: null,
        baseUnitId: unidad,
        type: 'stockable',
        soldByWeight: false,
      },
    });
    const productId = (product.body as ProductResponse).product.id;

    // The two bodies name the same combination in another case and another order,
    // so the canonical key is equal and the unique index of the product decides.
    const [first, second] = await Promise.all([
      request('POST', productVariantsPath(productId), {
        cookie: owner,
        body: {
          sku: 'CAM-M-ROJO',
          name: 'M / Rojo',
          attributes: { Talla: 'M', Color: 'Rojo' },
        },
      }),
      request('POST', productVariantsPath(productId), {
        cookie: owner,
        body: {
          sku: 'CAM-M-ROJO-2',
          name: 'Rojo / M',
          attributes: { color: 'rojo', talla: 'm' },
        },
      }),
    ]);

    expect([first.status, second.status].sort()).toEqual([201, 409]);
    const loser = first.status === 409 ? first : second;
    expect(errorOf(loser).message).toBe(CATALOG_ERROR_MESSAGES.duplicateVariantCombination);
    expect(errorOf(loser).fieldErrors).toEqual([
      { field: 'attributes', message: CATALOG_ERROR_MESSAGES.duplicateVariantCombination },
    ]);

    const rows = await target?.query<{ total: number }>(
      'select count(*)::int as total from catalog_variant where product_id = $1',
      [productId],
    );
    expect(rows?.rows[0]?.total).toBe(1);
    // The winner's state is the one stored: the loser wrote nothing.
    const stored = await target?.query<{ sku: string }>(
      'select sku from catalog_variant where product_id = $1',
      [productId],
    );
    expect(['CAM-M-ROJO', 'CAM-M-ROJO-2']).toContain(stored?.rows[0]?.sku);
  });
});
