import {
  API_V1_BASE_PATH,
  CATALOG_ERROR_MESSAGES,
  CATALOG_PATHS,
  IDENTITY_PATHS,
  catalogBarcodePath,
  catalogCategoryPath,
  catalogProductBarcodesPath,
  catalogPriceListDefaultPath,
  catalogProductComboPath,
  catalogUnitConversionsPath,
  PRICE_ERROR_MESSAGES,
  type ApiErrorEnvelope,
  type CategoryListResponse,
  type CategoryResponse,
  type BarcodeResponse,
  type PriceListResponse,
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
 *    committed (S9);
 * 5. two replacements of the component list of one combo — they take the combo
 *    product row `update`, so they serialise on it, no deadlock forms and the
 *    stored list is exactly one of the two (S32);
 * 6. a barcode created while the FIRST variant of its product is being created —
 *    the variant takes the product row `update` and the barcode takes it `share`
 *    before counting the variants, so a barcode without a variant cannot commit
 *    against a product that gained one (S6, S31).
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
  await waitForPaused('la actualización del factor');
}

/**
 * Waits until a session of this run is paused inside its write.
 *
 * `pg_sleep` in a trigger holds the transaction — and every lock it already took —
 * without doing anything, which is the window a race needs to be deterministic.
 */
async function waitForPaused(what: string): Promise<void> {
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
  throw new Error(`${what} nunca quedó detenida en su escritura`);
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

/** A stockable product of the business, counted in `unidad`, with the given type. */
async function createProduct(
  cookie: string,
  body: {
    sku: string;
    name: string;
    baseUnitId: string;
    type?: 'stockable' | 'service' | 'combo';
  },
): Promise<string> {
  const response = await request('POST', CATALOG_PATHS.products, {
    cookie,
    body: {
      categoryId: null,
      soldByWeight: false,
      ...body,
      type: body.type ?? 'stockable',
    },
  });
  expect(response.status).toBe(201);
  return (response.body as ProductResponse).product.id;
}

describe('concurrent replacement of a combo list (S32, S6)', () => {
  it('stores exactly one of the two lists and never deadlocks', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const combo = await createProduct(owner, {
      sku: 'COMBO-001',
      name: 'Combo desayuno',
      baseUnitId: unidad,
      type: 'combo',
    });
    const agua = await createProduct(owner, { sku: 'AGUA-001', name: 'Agua', baseUnitId: unidad });
    const pan = await createProduct(owner, { sku: 'PAN-001', name: 'Pan', baseUnitId: unidad });

    const first = [{ productId: agua, variantId: null, quantity: '1' }];
    const second = [{ productId: pan, variantId: null, quantity: '2' }];

    // Both replacements take the combo product row `update` first, so they
    // serialise: the second one waits, then replaces the list it found.
    const [one, other] = await Promise.all([
      request('PUT', catalogProductComboPath(combo), {
        cookie: owner,
        body: { components: first },
      }),
      request('PUT', catalogProductComboPath(combo), {
        cookie: owner,
        body: { components: second },
      }),
    ]);

    expect([one.status, other.status]).toEqual([200, 200]);
    const stored = await target?.query<{ product: string; quantity: string }>(
      `select component_product_id as product, quantity::text as quantity
         from catalog_combo_component
        where combo_product_id = $1
        order by position`,
      [combo],
    );
    const rows = stored?.rows ?? [];
    expect(rows).toHaveLength(1);
    const winner = rows[0];
    expect([agua, pan]).toContain(winner?.product);
    expect(winner?.quantity).toBe(winner?.product === agua ? '1.0000' : '2.0000');

    // Each unit that wrote its list appended one audit row, and nothing else.
    const trail = await target?.query<{ total: number }>(
      `select count(*)::int as total
         from catalog_audit_log
        where target_id = $1 and event = 'combo_components_replaced'`,
      [combo],
    );
    expect(trail?.rows[0]?.total).toBe(2);
  });
});

describe('a barcode created before the first variant of its product (S6, S31)', () => {
  it('refuses the first variant until the code without a variant is deactivated', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const product = await createProduct(owner, {
      sku: 'CAM-001',
      name: 'Camisa',
      baseUnitId: unidad,
    });
    const added = await request('POST', catalogProductBarcodesPath(product), {
      cookie: owner,
      body: { code: 'CAM-CODE', variantId: null, unitId: null },
    });
    expect(added.status).toBe(201);
    const barcode = (added.body as BarcodeResponse).barcode;

    // The code committed first, so the first variant has to wait for it: the
    // product would end up with variants and a code that names none (decision 0014).
    const refused = await request('POST', productVariantsPath(product), {
      cookie: owner,
      body: { sku: 'CAM-M', name: 'M', attributes: { Talla: 'M' } },
    });
    expect(refused.status).toBe(409);
    expect(errorOf(refused).message).toBe(CATALOG_ERROR_MESSAGES.variantlessBarcode);

    const variants = await target?.query<{ total: number }>(
      'select count(*)::int as total from catalog_variant where product_id = $1',
      [product],
    );
    expect(variants?.rows[0]?.total).toBe(0);

    const off = await request('POST', catalogBarcodePath(barcode.id, 'deactivate'), {
      cookie: owner,
      body: {},
    });
    expect(off.status).toBe(200);
    const created = await request('POST', productVariantsPath(product), {
      cookie: owner,
      body: { sku: 'CAM-M', name: 'M', attributes: { Talla: 'M' } },
    });
    expect(created.status).toBe(201);

    // The invariant still holds the other way round: a code without a variant
    // never shares a product with variants.
    const broken = await target?.query<{ total: number }>(
      `select count(*)::int as total
         from catalog_barcode b
        where b.variant_id is null
          and b.is_active
          and exists (select 1 from catalog_variant v where v.product_id = b.product_id)`,
    );
    expect(broken?.rows[0]?.total).toBe(0);
  });
});

describe('a barcode racing the first variant of its product (S6, S31)', () => {
  it('never lets a barcode without a variant commit against a product that gained one', async () => {
    const owner = await setup();
    const manager = await createManager(owner);
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const product = await createProduct(owner, {
      sku: 'CAM-001',
      name: 'Camisa',
      baseUnitId: unidad,
    });

    // The window of the race: the variant creation has taken the product row
    // `update` and is about to insert. A barcode created by another manager in
    // between used to read a count of zero and commit without a variant.
    await target?.query(`
      create function catalog_slow_variant_insert() returns trigger language plpgsql as $$
      begin
        perform pg_sleep(0.6);
        return new;
      end;
      $$;
      create trigger catalog_slow_variant_insert before insert on catalog_variant
      for each row execute function catalog_slow_variant_insert();
    `);

    const variantCreation = request(
      'POST',
      `${API_V1_BASE_PATH}/catalog/products/${encodeURIComponent(product)}/variants`,
      {
        cookie: owner,
        body: { sku: 'CAM-M', name: 'M', attributes: { Talla: 'M' } },
      },
    );
    await waitForPaused('la creación de la variante');

    const barcode = await request('POST', catalogProductBarcodesPath(product), {
      cookie: manager,
      body: { code: 'CAM-CODE', variantId: null, unitId: null },
    });
    const variant = await variantCreation;

    expect(variant.status).toBe(201);
    // The barcode waited for the product row, so it counted the variant and
    // refused to name none of them.
    expect(barcode.status).toBe(400);
    expect(errorOf(barcode).details).toEqual([CATALOG_ERROR_MESSAGES.barcodeVariantRequired]);
    expect(errorOf(barcode).fieldErrors).toEqual([
      { field: 'variantId', message: CATALOG_ERROR_MESSAGES.barcodeVariantRequired },
    ]);

    // The invariant: no product has variants and a barcode without one.
    const broken = await target?.query<{ total: number }>(
      `select count(*)::int as total
         from catalog_barcode b
        where b.variant_id is null
          and exists (select 1 from catalog_variant v where v.product_id = b.product_id)`,
    );
    expect(broken?.rows[0]?.total).toBe(0);
    const variants = await target?.query<{ total: number }>(
      'select count(*)::int as total from catalog_variant where product_id = $1',
      [product],
    );
    expect(variants?.rows[0]?.total).toBe(1);
  });
});

/** A price list of the business (S35); the concurrency file has no other one. */
async function createPriceList(
  cookie: string,
  name: string,
): Promise<PriceListResponse['priceList']> {
  const response = await request('POST', CATALOG_PATHS.priceLists, { cookie, body: { name } });
  expect(response.status).toBe(201);
  return (response.body as PriceListResponse).priceList;
}

/** A product of the business, counted in a unit the caller already has. */
async function createStockableProduct(
  cookie: string,
  sku: string,
  baseUnitId: string,
): Promise<string> {
  const response = await request('POST', CATALOG_PATHS.products, {
    cookie,
    body: {
      sku,
      name: sku,
      categoryId: null,
      baseUnitId,
      type: 'stockable',
      soldByWeight: false,
    },
  });
  expect(response.status).toBe(201);
  return (response.body as ProductResponse).product.id;
}

function priceBodyFor(
  priceListId: string,
  productId: string,
  unitId: string,
  amount: string,
  validFrom: string,
): Record<string, unknown> {
  return {
    priceListId,
    productId,
    variantId: null,
    unitId,
    currency: 'CUP',
    amount,
    validFrom,
    validTo: null,
  };
}

function inHours(hours: number): string {
  return new Date(Date.now() + hours * 3_600_000).toISOString();
}

describe('concurrent price-list and price writes (S35, S36, S37)', () => {
  it('leaves exactly one default list when two make-default requests run together', async () => {
    const owner = await setup();
    const first = await createPriceList(owner, 'Minorista');
    const second = await createPriceList(owner, 'Mayorista');

    // Both take every list row of the business `FOR UPDATE` in `id` order, so they
    // serialise on the rows and the single statement that moves the flag runs one at
    // a time: the partial unique index never sees two defaults (S35).
    const [left, right] = await Promise.all([
      request('POST', catalogPriceListDefaultPath(first.id), { cookie: owner, body: {} }),
      request('POST', catalogPriceListDefaultPath(second.id), { cookie: owner, body: {} }),
    ]);

    expect([left.status, right.status]).toEqual([200, 200]);
    const defaults = await target?.query<{ total: number }>(
      'select count(*)::int as total from catalog_price_list where is_default',
    );
    expect(defaults?.rows[0]?.total).toBe(1);
    // The last one to commit is the default; the flag is on exactly one list.
    const stored = await target?.query<{ id: string }>(
      'select id from catalog_price_list where is_default',
    );
    expect([first.id, second.id]).toContain(stored?.rows[0]?.id);
    // One audit row per move that actually changed the flag.
    const moved = await target?.query<{ total: number }>(
      `select count(*)::int as total from catalog_audit_log where event = 'price_list_default_changed'`,
    );
    expect(moved?.rows[0]?.total).toBe(1);
  });

  it('never leaves two overlapping prices when two sets of one key run together', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const product = await createStockableProduct(owner, 'CAM-001', unidad);
    const list = await createPriceList(owner, 'Minorista');

    const start = inHours(1);
    const later = inHours(2);
    const [left, right] = await Promise.all([
      request('POST', CATALOG_PATHS.prices, {
        cookie: owner,
        body: priceBodyFor(list.id, product, unidad, '19.99', start),
      }),
      request('POST', CATALOG_PATHS.prices, {
        cookie: owner,
        body: priceBodyFor(list.id, product, unidad, '24.50', later),
      }),
    ]);

    // No request ends in a 500: the loser either closes the winner's price or gets
    // the `409` of the exclusion constraint (S36, S37).
    for (const response of [left, right]) {
      expect([201, 409]).toContain(response.status);
    }
    const winners = left.status === 201 ? 1 : 0;
    expect(winners + (right.status === 201 ? 1 : 0)).toBeGreaterThanOrEqual(1);

    const rows = await target?.query<{ total: number }>(
      'select count(*)::int as total from catalog_price where product_id = $1',
      [product],
    );
    expect(rows?.rows[0]?.total).toBe(winners + (right.status === 201 ? 1 : 0));

    // The invariant S36 buys with the exclusion constraint: no two prices of one key
    // overlap in time.
    const overlaps = await target?.query<{ total: number }>(
      `select count(*)::int as total
         from catalog_price a
         join catalog_price b
           on a.business_id = b.business_id
          and a.price_list_id = b.price_list_id
          and a.product_id = b.product_id
          and coalesce(a.variant_id, '00000000-0000-0000-0000-000000000000'::uuid)
            = coalesce(b.variant_id, '00000000-0000-0000-0000-000000000000'::uuid)
          and a.unit_id = b.unit_id
          and a.currency = b.currency
          and a.id < b.id
          and tstzrange(a.valid_from, a.valid_to) && tstzrange(b.valid_from, b.valid_to)`,
    );
    expect(overlaps?.rows[0]?.total).toBe(0);
    for (const response of [left, right]) {
      if (response.status !== 409) {
        continue;
      }
      expect(errorOf(response).message).toBe(PRICE_ERROR_MESSAGES.overlappingPrice);
    }
  });
});
