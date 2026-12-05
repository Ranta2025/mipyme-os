import {
  API_V1_BASE_PATH,
  CATALOG_ERROR_MESSAGES,
  CATALOG_PATHS,
  IDENTITY_PATHS,
  PRICE_ERROR_MESSAGES,
  catalogPriceListDefaultPath,
  catalogPriceListPath,
  catalogPricePath,
  catalogPriceResolvePath,
  catalogProductPath,
  type ApiErrorEnvelope,
  type PriceListListResponse,
  type PriceListPricesResponse,
  type PriceListResponse,
  type PriceResolutionResponse,
  type PriceResponse,
  type ProductResponse,
  type UnitResponse,
  type UserResponse,
  type VariantResponse,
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
 * Price lists, prices and the resolution over real HTTP on a real PostgreSQL
 * (S35-S39), with the limited application role the integration harness provisions.
 *
 * The rules the server decides are proven here: the first list becomes the default,
 * `make-default` moves the flag in one transaction, the default list cannot be
 * deactivated and an inactive list cannot become the default, the name is unique
 * ignoring case, a new price closes the open one of the same key and inserts the
 * next one, repeating the current amount writes nothing, the exclusion constraint
 * refuses an overlap with its `409`, a price that started keeps its amount, the
 * variant rules of the product hold, and the resolution answers in the order S38
 * fixes.
 *
 * Every rejection asserts the exact Spanish message and that the stored rows and the
 * trail did not change. One installation holds exactly one business, so "foreign id"
 * is an id that is not a row of the session's business: it answers the same `404` as
 * one that never existed.
 */
const COOKIE_NAME = 'mipyme_session';
const OWNER_BODY = {
  businessName: 'Bodega La Esquina',
  ownerFullName: 'Ana Pérez',
  username: 'ana',
  password: 'frase segura 123',
};
const CASHIER_PASSWORD = 'clave cajera 123';
const MANAGER_PASSWORD = 'clave gerente 123';
const MISSING_ID = '00000000-0000-4000-8000-000000000000';

/** A future instant, so a price never starts in the past by clock drift. */
function soon(hours: number): string {
  return new Date(Date.now() + hours * 3_600_000).toISOString();
}

/** An instant that is already behind the clock. */
function ago(hours: number): string {
  return new Date(Date.now() - hours * 3_600_000).toISOString();
}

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

function errorOf(response: HttpResponse): ApiErrorEnvelope['error'] {
  return (response.body as ApiErrorEnvelope).error;
}

async function createUser(
  owner: string,
  username: string,
  role: 'admin' | 'cashier',
  password: string,
): Promise<string> {
  const created = await request('POST', IDENTITY_PATHS.users, {
    cookie: owner,
    body: { fullName: `Persona ${username}`, username, role, password },
  });
  expect(created.status).toBe(201);
  expect((created.body as UserResponse).user.role).toBe(role);
  return await loginAs(username, password);
}

async function createUnit(cookie: string, name: string, symbol: string): Promise<string> {
  const response = await request('POST', CATALOG_PATHS.units, { cookie, body: { name, symbol } });
  expect(response.status).toBe(201);
  return (response.body as UnitResponse).unit.id;
}

async function addConversion(
  cookie: string,
  fromUnitId: string,
  toUnitId: string,
  factor: string,
): Promise<void> {
  const response = await request(
    'POST',
    `${API_V1_BASE_PATH}/catalog/units/${fromUnitId}/conversions`,
    { cookie, body: { fromUnitId, toUnitId, factor } },
  );
  expect(response.status).toBe(201);
}

async function createProduct(
  cookie: string,
  body: { sku: string; name: string; baseUnitId: string; type?: 'stockable' | 'service' | 'combo' },
): Promise<ProductResponse['product']> {
  const response = await request('POST', CATALOG_PATHS.products, {
    cookie,
    body: {
      sku: body.sku,
      name: body.name,
      categoryId: null,
      baseUnitId: body.baseUnitId,
      type: body.type ?? 'stockable',
      soldByWeight: false,
    },
  });
  expect(response.status).toBe(201);
  return (response.body as ProductResponse).product;
}

async function createVariant(
  cookie: string,
  productId: string,
  sku: string,
  name: string,
): Promise<VariantResponse['variant']> {
  const response = await request(
    'POST',
    `${API_V1_BASE_PATH}/catalog/products/${productId}/variants`,
    { cookie, body: { sku, name, attributes: { Talla: name } } },
  );
  expect(response.status).toBe(201);
  return (response.body as VariantResponse).variant;
}

async function createList(cookie: string, name: string): Promise<PriceListResponse['priceList']> {
  const response = await request('POST', CATALOG_PATHS.priceLists, { cookie, body: { name } });
  expect(response.status).toBe(201);
  return (response.body as PriceListResponse).priceList;
}

interface Catalog {
  readonly unidad: string;
  readonly caja: string;
  readonly libra: string;
  readonly product: ProductResponse['product'];
  readonly list: PriceListResponse['priceList'];
  readonly second: PriceListResponse['priceList'];
}

/** A unit, a box, a pound, a product counted in the unit and two price lists. */
async function withCatalog(cookie: string): Promise<Catalog> {
  const unidad = await createUnit(cookie, 'Unidad', 'u');
  const caja = await createUnit(cookie, 'Caja', 'cj');
  const libra = await createUnit(cookie, 'Libra', 'lb');
  await addConversion(cookie, caja, unidad, '12');
  const product = await createProduct(cookie, {
    sku: 'CAM-001',
    name: 'Camisa',
    baseUnitId: unidad,
  });
  const list = await createList(cookie, 'Minorista');
  const second = await createList(cookie, 'Mayorista');
  return { unidad, caja, libra, product, list, second };
}

function priceBody(
  catalog: Catalog,
  overrides: Partial<{
    priceListId: string;
    productId: string;
    variantId: string | null;
    unitId: string;
    currency: string;
    amount: string;
    validFrom: string;
    validTo: string | null;
  }> = {},
): Record<string, unknown> {
  return {
    priceListId: catalog.list.id,
    productId: catalog.product.id,
    variantId: null,
    unitId: catalog.unidad,
    currency: 'CUP',
    amount: '19.99',
    validFrom: soon(1),
    validTo: null,
    ...overrides,
  };
}

async function setPrice(
  cookie: string,
  body: Record<string, unknown>,
): Promise<PriceResponse['price']> {
  const response = await request('POST', CATALOG_PATHS.prices, { cookie, body });
  expect(response.status).toBe(201);
  return (response.body as PriceResponse).price;
}

async function counts(): Promise<{ lists: number; prices: number; audit: number }> {
  const rows = await target?.query<{ lists: number; prices: number; audit: number }>(
    `select (select count(*)::int from catalog_price_list) as lists,
            (select count(*)::int from catalog_price) as prices,
            (select count(*)::int from catalog_audit_log) as audit`,
  );
  const row = rows?.rows[0];
  if (row === undefined) {
    throw new Error('no se pudieron contar los precios');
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

/** The `price_list_default_changed` rows of one list, oldest first. */
async function changesOf(targetId: string): Promise<readonly { new_values: unknown }[]> {
  const rows = await target?.query<{ new_values: unknown }>(
    `select new_values
       from catalog_audit_log
      where target_id = $1 and event = 'price_list_default_changed'
      order by occurred_at`,
    [targetId],
  );
  return rows?.rows ?? [];
}

async function storedPrice(
  id: string,
): Promise<{ amount: string; valid_from: Date; valid_to: Date | null } | undefined> {
  const rows = await target?.query<{ amount: string; valid_from: Date; valid_to: Date | null }>(
    'select amount, valid_from, valid_to from catalog_price where id = $1',
    [id],
  );
  return rows?.rows[0];
}

describe('price lists over HTTP (S35)', () => {
  it('makes the first list the default, lists it and audits its creation', async () => {
    const owner = await setup();

    const first = await createList(owner, '  Minorista ');
    expect(first).toMatchObject({ name: 'Minorista', isDefault: true, isActive: true });
    const second = await createList(owner, 'Mayorista');
    expect(second).toMatchObject({ name: 'Mayorista', isDefault: false, isActive: true });

    const list = await request('GET', CATALOG_PATHS.priceLists, { cookie: owner });
    expect(list.status).toBe(200);
    expect(list.headers.get('cache-control')).toBe('no-store');
    // S35: the lists come ordered by name, ignoring case.
    expect((list.body as PriceListListResponse).priceLists).toEqual([second, first]);

    const one = await request('GET', catalogPriceListPath(first.id), { cookie: owner });
    expect(one.status).toBe(200);
    expect(one.headers.get('cache-control')).toBe('no-store');
    expect((one.body as PriceListResponse).priceList).toEqual(first);

    expect(await auditRows(first.id)).toEqual([
      {
        event: 'price_list_created',
        old_values: null,
        new_values: { name: 'Minorista', isDefault: true, isActive: true },
      },
    ]);
  });

  it('refuses a name taken ignoring case with the message next to name', async () => {
    const owner = await setup();
    const first = await createList(owner, 'Minorista');
    const before = await counts();

    const response = await request('POST', CATALOG_PATHS.priceLists, {
      cookie: owner,
      body: { name: ' minorista ' },
    });

    expect(response.status).toBe(409);
    expect(errorOf(response).code).toBe('CONFLICT');
    expect(errorOf(response).message).toBe(PRICE_ERROR_MESSAGES.duplicatePriceListName);
    expect(errorOf(response).fieldErrors).toEqual([
      { field: 'name', message: PRICE_ERROR_MESSAGES.duplicatePriceListName },
    ]);
    expect(await counts()).toEqual(before);
    expect(await auditRows(first.id)).toHaveLength(1);
  });

  it('renames a list and writes nothing when the name does not change', async () => {
    const owner = await setup();
    const first = await createList(owner, 'Minorista');

    const renamed = await request('PATCH', catalogPriceListPath(first.id), {
      cookie: owner,
      body: { name: 'Minorista CUP' },
    });
    expect(renamed.status).toBe(200);
    expect((renamed.body as PriceListResponse).priceList).toMatchObject({
      name: 'Minorista CUP',
      isDefault: true,
    });
    expect(await auditRows(first.id)).toContainEqual({
      event: 'price_list_renamed',
      old_values: { name: 'Minorista' },
      new_values: { name: 'Minorista CUP' },
    });

    const before = await counts();
    const same = await request('PATCH', catalogPriceListPath(first.id), {
      cookie: owner,
      body: { name: 'Minorista CUP' },
    });
    expect(same.status).toBe(200);
    expect(await counts()).toEqual(before);
  });

  it('moves the default flag in one step and audits it', async () => {
    const owner = await setup();
    const first = await createList(owner, 'Minorista');
    const second = await createList(owner, 'Mayorista');

    const moved = await request('POST', catalogPriceListDefaultPath(second.id), {
      cookie: owner,
      body: {},
    });
    expect(moved.status).toBe(200);
    expect((moved.body as PriceListResponse).priceList.isDefault).toBe(true);

    const list = await request('GET', CATALOG_PATHS.priceLists, { cookie: owner });
    const lists = (list.body as PriceListListResponse).priceLists;
    expect(lists.filter((entry) => entry.isDefault)).toEqual([
      expect.objectContaining({ id: second.id }),
    ]);
    expect(lists.find((entry) => entry.id === first.id)?.isDefault).toBe(false);
    expect(await auditRows(second.id)).toContainEqual({
      event: 'price_list_default_changed',
      old_values: { isDefault: false },
      new_values: { isDefault: true, previousDefaultPriceListId: first.id },
    });
  });

  it('moves the default flag back to an earlier list (S35)', async () => {
    const owner = await setup();
    const first = await createList(owner, 'Minorista');
    const second = await createList(owner, 'Mayorista');

    const forward = await request('POST', catalogPriceListDefaultPath(second.id), {
      cookie: owner,
      body: {},
    });
    expect(forward.status).toBe(200);

    // The target row is scanned before the current default here, which is why the
    // adapter clears the stored default first instead of moving both rows in one
    // statement: the non-deferrable partial unique index is checked row by row.
    const back = await request('POST', catalogPriceListDefaultPath(first.id), {
      cookie: owner,
      body: {},
    });
    expect(back.status).toBe(200);
    expect((back.body as PriceListResponse).priceList).toMatchObject({
      id: first.id,
      isDefault: true,
    });

    const list = await request('GET', CATALOG_PATHS.priceLists, { cookie: owner });
    const lists = (list.body as PriceListListResponse).priceLists;
    expect(lists.filter((entry) => entry.isDefault)).toEqual([
      expect.objectContaining({ id: first.id }),
    ]);
    expect(lists.find((entry) => entry.id === second.id)?.isDefault).toBe(false);

    expect(await auditRows(second.id)).toContainEqual({
      event: 'price_list_default_changed',
      old_values: { isDefault: false },
      new_values: { isDefault: true, previousDefaultPriceListId: first.id },
    });
    expect(await auditRows(first.id)).toContainEqual({
      event: 'price_list_default_changed',
      old_values: { isDefault: false },
      new_values: { isDefault: true, previousDefaultPriceListId: second.id },
    });
  });

  it('keeps exactly one default through three moves in a row (S35)', async () => {
    const owner = await setup();
    const first = await createList(owner, 'Minorista');
    const second = await createList(owner, 'Mayorista');

    // A -> B -> A -> B, each move in its own request: the stored flag is on one
    // list after every one of them, whichever order the rows are scanned in.
    for (const move of [second, first, second]) {
      const moved = await request('POST', catalogPriceListDefaultPath(move.id), {
        cookie: owner,
        body: {},
      });
      expect(moved.status).toBe(200);
      const stored = await target?.query<{ id: string }>(
        'select id from catalog_price_list where is_default',
      );
      expect(stored?.rows.map((row) => row.id)).toEqual([move.id]);
    }

    const changes = async (targetId: string): Promise<readonly unknown[]> =>
      (await changesOf(targetId)).map((row) => row.new_values);
    expect(await changes(second.id)).toEqual([
      { isDefault: true, previousDefaultPriceListId: first.id },
      { isDefault: true, previousDefaultPriceListId: first.id },
    ]);
    expect(await changes(first.id)).toEqual([
      { isDefault: true, previousDefaultPriceListId: second.id },
    ]);
  });

  it('refuses deactivating the default list and making an inactive one the default', async () => {
    const owner = await setup();
    const first = await createList(owner, 'Minorista');
    const second = await createList(owner, 'Mayorista');

    const before = await counts();
    const refused = await request('POST', catalogPriceListPath(first.id, 'deactivate'), {
      cookie: owner,
      body: {},
    });
    expect(refused.status).toBe(409);
    expect(errorOf(refused).code).toBe('CONFLICT');
    expect(errorOf(refused).message).toBe(PRICE_ERROR_MESSAGES.defaultPriceListCannotBeDeactivated);
    expect(await counts()).toEqual(before);

    const off = await request('POST', catalogPriceListPath(second.id, 'deactivate'), {
      cookie: owner,
      body: {},
    });
    expect(off.status).toBe(200);
    expect((off.body as PriceListResponse).priceList.isActive).toBe(false);

    const beforeDefault = await counts();
    const inactive = await request('POST', catalogPriceListDefaultPath(second.id), {
      cookie: owner,
      body: {},
    });
    expect(inactive.status).toBe(409);
    expect(errorOf(inactive).message).toBe(PRICE_ERROR_MESSAGES.inactivePriceListCannotBeDefault);
    expect(await counts()).toEqual(beforeDefault);

    const on = await request('POST', catalogPriceListPath(second.id, 'reactivate'), {
      cookie: owner,
      body: {},
    });
    expect(on.status).toBe(200);
    expect((on.body as PriceListResponse).priceList.isActive).toBe(true);
    expect(await auditRows(second.id)).toEqual([
      expect.objectContaining({ event: 'price_list_created' }),
      {
        event: 'price_list_deactivated',
        old_values: { isActive: true },
        new_values: { isActive: false },
      },
      {
        event: 'price_list_reactivated',
        old_values: { isActive: false },
        new_values: { isActive: true },
      },
    ]);
  });

  it('answers an unknown or malformed list as 404, changing nothing', async () => {
    const owner = await setup();
    await createList(owner, 'Minorista');
    const before = await counts();

    for (const path of [catalogPriceListPath(MISSING_ID), catalogPriceListPath('no-es-un-id')]) {
      const read = await request('GET', path, { cookie: owner });
      expect(read.status, path).toBe(404);
      expect(errorOf(read).message).toBe(PRICE_ERROR_MESSAGES.unknownPriceList);

      const renamed = await request('PATCH', path, { cookie: owner, body: { name: 'Otra' } });
      expect(renamed.status, path).toBe(404);

      const off = await request('POST', `${path}/deactivate`, { cookie: owner, body: {} });
      expect(off.status, path).toBe(404);
    }
    expect(await counts()).toEqual(before);
  });
});

describe('prices over HTTP (S36, S37)', () => {
  it('stores a price, reads it and audits its amount and currency', async () => {
    const owner = await setup();
    const catalog = await withCatalog(owner);
    const validFrom = soon(1);

    const price = await setPrice(owner, priceBody(catalog, { validFrom }));
    expect(price).toMatchObject({
      priceListId: catalog.list.id,
      productId: catalog.product.id,
      variantId: null,
      unitId: catalog.unidad,
      currency: 'CUP',
      amount: '19.99000000',
      validFrom,
      validTo: null,
    });
    expect(await auditRows(price.id)).toEqual([
      {
        event: 'price_set',
        old_values: null,
        new_values: { amount: '19.99000000', currency: 'CUP', validFrom },
      },
    ]);

    const one = await request('GET', catalogPricePath(price.id), { cookie: owner });
    expect(one.status).toBe(200);
    expect(one.headers.get('cache-control')).toBe('no-store');
    expect((one.body as PriceResponse).price).toEqual(price);

    const page = await request('GET', `${CATALOG_PATHS.prices}?priceListId=${catalog.list.id}`, {
      cookie: owner,
    });
    expect(page.status).toBe(200);
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect((page.body as PriceListPricesResponse).prices).toEqual([price]);
  });

  it('takes a box price, a unit with a conversion to the base unit', async () => {
    const owner = await setup();
    const catalog = await withCatalog(owner);

    const price = await setPrice(
      owner,
      priceBody(catalog, { unitId: catalog.caja, amount: '239.88' }),
    );
    expect(price).toMatchObject({ unitId: catalog.caja, amount: '239.88000000' });
  });

  it('closes the open price of the key at the new start and keeps its amount', async () => {
    const owner = await setup();
    const catalog = await withCatalog(owner);
    const start = soon(1);
    const later = soon(2);

    const first = await setPrice(owner, priceBody(catalog, { validFrom: start }));
    const second = await setPrice(owner, priceBody(catalog, { validFrom: later, amount: '24.50' }));

    const closed = await storedPrice(first.id);
    expect(closed?.amount).toBe('19.99000000');
    expect(new Date(closed?.valid_from ?? 0).toISOString()).toBe(start);
    expect(new Date(closed?.valid_to ?? 0).toISOString()).toBe(later);

    expect(second).toMatchObject({ amount: '24.50000000', validFrom: later, validTo: null });
    expect((await counts()).prices).toBe(1 + 1);
    expect(await auditRows(second.id)).toEqual([
      {
        event: 'price_set',
        old_values: { amount: '19.99000000', currency: 'CUP' },
        new_values: { amount: '24.50000000', currency: 'CUP', validFrom: later },
      },
    ]);
  });

  it('treats a repeated amount as a no-op, padded decimals included', async () => {
    const owner = await setup();
    const catalog = await withCatalog(owner);
    const validFrom = soon(1);
    const first = await setPrice(owner, priceBody(catalog, { amount: '10.00000000', validFrom }));
    const before = await counts();

    // The very same open-ended request again: same key, same amount, no end and
    // the start it already has, so it answers the stored price and writes nothing.
    const repeated = await request('POST', CATALOG_PATHS.prices, {
      cookie: owner,
      body: priceBody(catalog, { amount: '10', validFrom }),
    });

    expect(repeated.status).toBe(201);
    expect((repeated.body as PriceResponse).price.id).toBe(first.id);
    expect(await counts()).toEqual(before);
    expect(await auditRows(first.id)).toEqual([
      {
        event: 'price_set',
        old_values: null,
        new_values: { amount: '10.00000000', currency: 'CUP', validFrom },
      },
    ]);
  });

  it('refuses the amount of a scheduled price asked for an earlier start (S37)', async () => {
    const owner = await setup();
    const catalog = await withCatalog(owner);
    const current = soon(1);
    const scheduled = soon(3);
    const earlier = soon(2);

    await setPrice(owner, priceBody(catalog, { amount: '5', validFrom: current }));
    const future = await setPrice(
      owner,
      priceBody(catalog, { amount: '10', validFrom: scheduled }),
    );
    const before = await counts();

    // The open price starts later than the request: it cannot be closed at the
    // requested instant, so the answer is the refusal that says so instead of a
    // success that answers the future row and leaves the current price in force.
    const repeated = await request('POST', CATALOG_PATHS.prices, {
      cookie: owner,
      body: priceBody(catalog, { amount: '10', validFrom: earlier }),
    });

    expect(repeated.status).toBe(400);
    expect(errorOf(repeated).details).toEqual([PRICE_ERROR_MESSAGES.priceEndBeforeStart]);
    expect(errorOf(repeated).fieldErrors).toEqual([
      { field: 'validTo', message: PRICE_ERROR_MESSAGES.priceEndBeforeStart },
    ]);
    expect(await counts()).toEqual(before);
    expect(await auditRows(future.id)).toEqual([
      {
        event: 'price_set',
        old_values: { amount: '5.00000000', currency: 'CUP' },
        new_values: { amount: '10.00000000', currency: 'CUP', validFrom: scheduled },
      },
    ]);
  });

  it('stores the bounded end of a repeated amount instead of dropping it (S37)', async () => {
    const owner = await setup();
    const catalog = await withCatalog(owner);
    const start = soon(1);
    const moved = soon(2);
    const end = soon(3);

    const first = await setPrice(
      owner,
      priceBody(catalog, { amount: '10.00000000', validFrom: start }),
    );
    const before = await counts();

    // Same amount, but the request bounds the end: it is a new price, so the old
    // one is closed at its start and the bounded one is stored with it.
    const response = await request('POST', CATALOG_PATHS.prices, {
      cookie: owner,
      body: priceBody(catalog, { amount: '10', validFrom: moved, validTo: end }),
    });

    expect(response.status).toBe(201);
    const bounded = (response.body as PriceResponse).price;
    expect(bounded).toMatchObject({ amount: '10.00000000', validFrom: moved, validTo: end });
    expect(bounded.id).not.toBe(first.id);

    const closed = await storedPrice(first.id);
    expect(closed?.amount).toBe('10.00000000');
    expect(new Date(closed?.valid_to ?? 0).toISOString()).toBe(moved);

    expect((await counts()).prices).toBe(before.prices + 1);
    expect((await counts()).audit).toBe(before.audit + 1);
    expect(await auditRows(first.id)).toEqual([
      {
        event: 'price_set',
        old_values: null,
        new_values: { amount: '10.00000000', currency: 'CUP', validFrom: start },
      },
    ]);
    expect(await auditRows(bounded.id)).toEqual([
      {
        event: 'price_set',
        old_values: { amount: '10.00000000', currency: 'CUP' },
        new_values: { amount: '10.00000000', currency: 'CUP', validFrom: moved },
      },
    ]);
  });

  it('refuses a start in the past and an end that is not after the start', async () => {
    const owner = await setup();
    const catalog = await withCatalog(owner);
    const before = await counts();

    const past = await request('POST', CATALOG_PATHS.prices, {
      cookie: owner,
      body: priceBody(catalog, { validFrom: ago(1) }),
    });
    expect(past.status).toBe(400);
    expect(errorOf(past).code).toBe('VALIDATION_ERROR');
    expect(errorOf(past).details).toEqual([PRICE_ERROR_MESSAGES.priceStartsInThePast]);
    expect(errorOf(past).fieldErrors).toEqual([
      { field: 'validFrom', message: PRICE_ERROR_MESSAGES.priceStartsInThePast },
    ]);

    const endPast = await request('POST', CATALOG_PATHS.prices, {
      cookie: owner,
      body: priceBody(catalog, { validFrom: soon(1), validTo: ago(1) }),
    });
    expect(endPast.status).toBe(400);
    expect(errorOf(endPast).fieldErrors).toEqual([
      { field: 'validTo', message: PRICE_ERROR_MESSAGES.priceEndInThePast },
    ]);

    const endBefore = await request('POST', CATALOG_PATHS.prices, {
      cookie: owner,
      body: priceBody(catalog, { validFrom: soon(3), validTo: soon(2) }),
    });
    expect(endBefore.status).toBe(400);
    expect(errorOf(endBefore).fieldErrors).toEqual([
      { field: 'validTo', message: PRICE_ERROR_MESSAGES.priceEndBeforeStart },
    ]);

    expect(await counts()).toEqual(before);
  });

  it('refuses an amount outside the kernel scale and a currency outside the kernel set', async () => {
    const owner = await setup();
    const catalog = await withCatalog(owner);
    const before = await counts();

    for (const [body, field, message] of [
      [{ amount: '19.990000001' }, 'amount', PRICE_ERROR_MESSAGES.invalidPriceAmount],
      [{ amount: '-1' }, 'amount', PRICE_ERROR_MESSAGES.invalidPriceAmount],
      [{ currency: 'BTC' }, 'currency', PRICE_ERROR_MESSAGES.invalidPriceCurrency],
    ] as const) {
      const response = await request('POST', CATALOG_PATHS.prices, {
        cookie: owner,
        body: priceBody(catalog, body),
      });
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(errorOf(response).fieldErrors).toEqual([{ field, message }]);
    }
    expect(await counts()).toEqual(before);
  });

  it('refuses a unit with no conversion to the base unit', async () => {
    const owner = await setup();
    const catalog = await withCatalog(owner);
    const before = await counts();

    const response = await request('POST', CATALOG_PATHS.prices, {
      cookie: owner,
      body: priceBody(catalog, { unitId: catalog.libra }),
    });

    expect(response.status).toBe(400);
    expect(errorOf(response).details).toEqual([PRICE_ERROR_MESSAGES.priceUnitNotConvertible]);
    expect(errorOf(response).fieldErrors).toEqual([
      { field: 'unitId', message: PRICE_ERROR_MESSAGES.priceUnitNotConvertible },
    ]);
    expect(await counts()).toEqual(before);
  });

  it('refuses a range that overlaps a stored one with the 409 of the exclusion constraint', async () => {
    const owner = await setup();
    const catalog = await withCatalog(owner);
    const end = soon(3);
    const first = await setPrice(owner, priceBody(catalog, { validFrom: soon(1), validTo: end }));
    const before = await counts();

    const response = await request('POST', CATALOG_PATHS.prices, {
      cookie: owner,
      body: priceBody(catalog, { validFrom: soon(2), validTo: soon(4) }),
    });

    expect(response.status).toBe(409);
    expect(errorOf(response).code).toBe('CONFLICT');
    expect(errorOf(response).message).toBe(PRICE_ERROR_MESSAGES.overlappingPrice);
    expect(await counts()).toEqual(before);
    const stored = await storedPrice(first.id);
    expect(stored?.amount).toBe('19.99000000');
    expect(new Date(stored?.valid_to ?? 0).toISOString()).toBe(end);
  });

  it('ends a price, refuses a second end and never changes an amount', async () => {
    const owner = await setup();
    const catalog = await withCatalog(owner);
    const price = await setPrice(owner, priceBody(catalog, { validFrom: soon(1) }));
    const end = soon(2);

    const ended = await request('POST', catalogPricePath(price.id, 'end'), {
      cookie: owner,
      body: { validTo: end },
    });
    expect(ended.status).toBe(200);
    expect((ended.body as PriceResponse).price).toMatchObject({
      id: price.id,
      amount: '19.99000000',
      validTo: end,
    });
    expect(await auditRows(price.id)).toContainEqual({
      event: 'price_ended',
      old_values: { amount: '19.99000000', currency: 'CUP', validTo: null },
      new_values: { amount: '19.99000000', currency: 'CUP', validTo: end },
    });

    const before = await counts();
    const twice = await request('POST', catalogPricePath(price.id, 'end'), {
      cookie: owner,
      body: { validTo: soon(3) },
    });
    expect(twice.status).toBe(409);
    expect(errorOf(twice).message).toBe(PRICE_ERROR_MESSAGES.pastPriceCannotChange);
    expect(await counts()).toEqual(before);

    const past = await request('POST', catalogPricePath(price.id, 'end'), {
      cookie: owner,
      body: { validTo: ago(2) },
    });
    expect(past.status).toBe(409);
    expect(await counts()).toEqual(before);
  });

  it('refuses ending a price in the past or before its start', async () => {
    const owner = await setup();
    const catalog = await withCatalog(owner);
    const price = await setPrice(owner, priceBody(catalog, { validFrom: soon(2) }));
    const before = await counts();

    const pastEnd = await request('POST', catalogPricePath(price.id, 'end'), {
      cookie: owner,
      body: { validTo: ago(1) },
    });
    expect(pastEnd.status).toBe(400);
    expect(errorOf(pastEnd).fieldErrors).toEqual([
      { field: 'validTo', message: PRICE_ERROR_MESSAGES.priceEndInThePast },
    ]);

    const earlyEnd = await request('POST', catalogPricePath(price.id, 'end'), {
      cookie: owner,
      body: { validTo: soon(1) },
    });
    expect(earlyEnd.status).toBe(400);
    expect(errorOf(earlyEnd).fieldErrors).toEqual([
      { field: 'validTo', message: PRICE_ERROR_MESSAGES.priceEndBeforeStart },
    ]);
    expect(await counts()).toEqual(before);
  });

  it('answers an unknown price, product, list or unit of the business as 404', async () => {
    const owner = await setup();
    const catalog = await withCatalog(owner);
    const before = await counts();

    const read = await request('GET', catalogPricePath(MISSING_ID), { cookie: owner });
    expect(read.status).toBe(404);
    expect(errorOf(read).message).toBe(PRICE_ERROR_MESSAGES.unknownPrice);

    const malformed = await request('GET', catalogPricePath('no-es-un-id'), { cookie: owner });
    expect(malformed.status).toBe(404);

    const unknownList = await request('GET', `${CATALOG_PATHS.prices}?priceListId=${MISSING_ID}`, {
      cookie: owner,
    });
    expect(unknownList.status).toBe(404);
    expect(errorOf(unknownList).message).toBe(PRICE_ERROR_MESSAGES.unknownPriceList);

    for (const body of [
      { priceListId: MISSING_ID },
      { productId: MISSING_ID },
      { unitId: MISSING_ID },
    ]) {
      const response = await request('POST', CATALOG_PATHS.prices, {
        cookie: owner,
        body: priceBody(catalog, body),
      });
      expect(response.status, JSON.stringify(body)).toBe(404);
    }
    expect(await counts()).toEqual(before);
  });
});

describe('the variant rules of a price (S36)', () => {
  it('refuses a variant the product cannot have or that belongs to another product', async () => {
    const owner = await setup();
    const catalog = await withCatalog(owner);
    const plain = await createProduct(owner, {
      sku: 'GORRA-001',
      name: 'Gorra',
      baseUnitId: catalog.unidad,
    });
    const withVariants = await createProduct(owner, {
      sku: 'PANT-001',
      name: 'Pantalón',
      baseUnitId: catalog.unidad,
    });
    const foreign = await createVariant(owner, withVariants.id, 'PANT-M', 'M');
    const before = await counts();

    const notAllowed = await request('POST', CATALOG_PATHS.prices, {
      cookie: owner,
      body: priceBody(catalog, { productId: plain.id, variantId: foreign.id }),
    });
    expect(notAllowed.status).toBe(400);
    expect(errorOf(notAllowed).details).toEqual([PRICE_ERROR_MESSAGES.priceVariantNotAllowed]);
    expect(errorOf(notAllowed).fieldErrors).toEqual([
      { field: 'variantId', message: PRICE_ERROR_MESSAGES.priceVariantNotAllowed },
    ]);

    const foreignVariant = await request('POST', CATALOG_PATHS.prices, {
      cookie: owner,
      body: priceBody(catalog, { productId: withVariants.id, variantId: MISSING_ID }),
    });
    expect(foreignVariant.status).toBe(404);
    expect(errorOf(foreignVariant).message).toBe(CATALOG_ERROR_MESSAGES.unknownVariant);
    expect(await counts()).toEqual(before);
  });

  it('refuses a variant of another product even when the product has variants', async () => {
    const owner = await setup();
    const catalog = await withCatalog(owner);
    const camisa = await createProduct(owner, {
      sku: 'CAM-VAR',
      name: 'Camisa con tallas',
      baseUnitId: catalog.unidad,
    });
    const camisaVariant = await createVariant(owner, camisa.id, 'CAM-VAR-M', 'M');
    const otra = await createProduct(owner, {
      sku: 'OTRA-001',
      name: 'Otra camisa',
      baseUnitId: catalog.unidad,
    });
    await createVariant(owner, otra.id, 'OTRA-M', 'M');
    const otraVariant = await createVariant(owner, otra.id, 'OTRA-L', 'L');
    const before = await counts();

    const response = await request('POST', CATALOG_PATHS.prices, {
      cookie: owner,
      body: priceBody(catalog, {
        productId: camisa.id,
        variantId: otraVariant.id,
      }),
    });
    expect(response.status).toBe(400);
    expect(errorOf(response).details).toEqual([PRICE_ERROR_MESSAGES.priceVariantForeign]);
    expect(errorOf(response).fieldErrors).toEqual([
      { field: 'variantId', message: PRICE_ERROR_MESSAGES.priceVariantForeign },
    ]);
    expect(await counts()).toEqual(before);

    // The variant of the product itself is accepted next to a product-level price.
    await setPrice(owner, priceBody(catalog, { productId: camisa.id, amount: '19.99' }));
    const variantPrice = await setPrice(
      owner,
      priceBody(catalog, { productId: camisa.id, variantId: camisaVariant.id, amount: '21.99' }),
    );
    expect(variantPrice.variantId).toBe(camisaVariant.id);
  });
});

describe('the resolution of a sale price (S38)', () => {
  it('answers the variant price, else the product-level price, else nothing', async () => {
    const owner = await setup();
    const catalog = await withCatalog(owner);
    const camisa = await createProduct(owner, {
      sku: 'CAM-VAR',
      name: 'Camisa con tallas',
      baseUnitId: catalog.unidad,
    });
    const variant = await createVariant(owner, camisa.id, 'CAM-VAR-M', 'M');
    const at = soon(2);
    await setPrice(
      owner,
      priceBody(catalog, {
        productId: camisa.id,
        validFrom: soon(1),
        amount: '19.99',
      }),
    );

    const onlyProductLevel = await request(
      'GET',
      catalogPriceResolvePath({
        productId: camisa.id,
        variantId: variant.id,
        unitId: catalog.unidad,
        currency: 'CUP',
        at,
      }),
      { cookie: owner },
    );
    expect(onlyProductLevel.status).toBe(200);
    expect(onlyProductLevel.headers.get('cache-control')).toBe('no-store');
    expect((onlyProductLevel.body as PriceResolutionResponse).price).toMatchObject({
      variantId: null,
      amount: '19.99000000',
    });

    await setPrice(
      owner,
      priceBody(catalog, {
        productId: camisa.id,
        variantId: variant.id,
        validFrom: soon(1),
        amount: '21.99',
      }),
    );
    const variantPrice = await request(
      'GET',
      catalogPriceResolvePath({
        productId: camisa.id,
        variantId: variant.id,
        unitId: catalog.unidad,
        currency: 'CUP',
        at,
      }),
      { cookie: owner },
    );
    expect(variantPrice.status).toBe(200);
    expect((variantPrice.body as PriceResolutionResponse).price).toMatchObject({
      variantId: variant.id,
      amount: '21.99000000',
    });

    // Nothing applies to another currency, and an unknown product answers nothing.
    for (const path of [
      catalogPriceResolvePath({
        productId: camisa.id,
        variantId: variant.id,
        unitId: catalog.unidad,
        currency: 'USD',
        at,
      }),
      catalogPriceResolvePath({
        productId: MISSING_ID,
        unitId: catalog.unidad,
        currency: 'CUP',
        at,
      }),
      catalogPriceResolvePath({
        productId: camisa.id,
        unitId: catalog.unidad,
        currency: 'CUP',
        at: soon(0.5),
      }),
    ]) {
      const empty = await request('GET', path, { cookie: owner });
      expect(empty.status, path).toBe(200);
      expect((empty.body as PriceResolutionResponse).price).toBeNull();
    }
  });

  it('resolves nothing for an inactive list, product or variant', async () => {
    const owner = await setup();
    const catalog = await withCatalog(owner);
    const at = soon(2);
    const price = await setPrice(owner, priceBody(catalog, { validFrom: soon(1) }));

    const resolved = async (priceListId: string | null) =>
      await request(
        'GET',
        catalogPriceResolvePath({
          productId: catalog.product.id,
          unitId: catalog.unidad,
          currency: 'CUP',
          at,
          ...(priceListId === null ? {} : { priceListId }),
        }),
        { cookie: owner },
      );

    expect(((await resolved(null)).body as PriceResolutionResponse).price?.id).toBe(price.id);

    // Another list with a price of its own, deactivated: it stops pricing (S38).
    await setPrice(
      owner,
      priceBody(catalog, { priceListId: catalog.second.id, validFrom: soon(1), amount: '17.99' }),
    );
    expect(
      ((await resolved(catalog.second.id)).body as PriceResolutionResponse).price?.amount,
    ).toBe('17.99000000');
    const off = await request('POST', catalogPriceListPath(catalog.second.id, 'deactivate'), {
      cookie: owner,
      body: {},
    });
    expect(off.status).toBe(200);
    expect(((await resolved(catalog.second.id)).body as PriceResolutionResponse).price).toBeNull();
    expect(((await resolved(null)).body as PriceResolutionResponse).price?.id).toBe(price.id);

    // An inactive product resolves to nothing.
    const productOff = await request('POST', catalogProductPath(catalog.product.id, 'deactivate'), {
      cookie: owner,
      body: {},
    });
    expect(productOff.status).toBe(200);
    expect(((await resolved(null)).body as PriceResolutionResponse).price).toBeNull();
  });

  it('resolves nothing for an inactive variant', async () => {
    const owner = await setup();
    const catalog = await withCatalog(owner);
    const camisa = await createProduct(owner, {
      sku: 'CAM-VAR',
      name: 'Camisa con tallas',
      baseUnitId: catalog.unidad,
    });
    const variant = await createVariant(owner, camisa.id, 'CAM-VAR-M', 'M');
    await setPrice(
      owner,
      priceBody(catalog, {
        productId: camisa.id,
        variantId: variant.id,
        validFrom: soon(1),
      }),
    );
    const at = soon(2);
    const path = catalogPriceResolvePath({
      productId: camisa.id,
      variantId: variant.id,
      unitId: catalog.unidad,
      currency: 'CUP',
      at,
    });

    const before = await request('GET', path, { cookie: owner });
    expect((before.body as PriceResolutionResponse).price).not.toBeNull();

    const off = await request(
      'POST',
      `${API_V1_BASE_PATH}/catalog/variants/${variant.id}/deactivate`,
      { cookie: owner, body: {} },
    );
    expect(off.status).toBe(200);
    const after = await request('GET', path, { cookie: owner });
    expect((after.body as PriceResolutionResponse).price).toBeNull();
  });

  it('accepts the instant as absent and the list as the default one', async () => {
    const owner = await setup();
    const catalog = await withCatalog(owner);
    // A price that already started is the one a resolution without `at` sees; the
    // API refuses to create one, so this one is written as the owner of the schema.
    const startedAt = ago(1);
    const created = await target?.query<{ id: string }>(
      `insert into catalog_price
         (business_id, price_list_id, product_id, variant_id, unit_id, currency, amount,
          valid_from, valid_to, actor_user_id)
       select catalog_price_list.business_id, catalog_price_list.id, $1, null, $2, 'CUP',
              19.99, $3, null, identity_user.id
         from catalog_price_list, identity_user
        where catalog_price_list.id = $4 and identity_user.username = 'ana'
       returning id`,
      [catalog.product.id, catalog.unidad, startedAt, catalog.list.id],
    );
    expect(created?.rows[0]?.id).toBeDefined();

    // The path of the contract always carries `at`; asking for "now" leaves it out
    // of the query, which is the case S38 fixes.
    const response = await request(
      'GET',
      `${CATALOG_PATHS.priceResolve}?productId=${catalog.product.id}` +
        `&unitId=${catalog.unidad}&currency=CUP`,
      { cookie: owner },
    );
    expect(response.status).toBe(200);
    expect((response.body as PriceResolutionResponse).price?.id).toBe(created?.rows[0]?.id);
  });
});

describe('permissions of the price surface (S39)', () => {
  it('answers 401 without a session on every price route', async () => {
    for (const [method, path] of [
      ['GET', CATALOG_PATHS.priceLists],
      ['POST', CATALOG_PATHS.priceLists],
      ['GET', catalogPriceListPath(MISSING_ID)],
      ['PATCH', catalogPriceListPath(MISSING_ID)],
      ['POST', catalogPriceListDefaultPath(MISSING_ID)],
      ['GET', CATALOG_PATHS.prices],
      ['POST', CATALOG_PATHS.prices],
      [
        'GET',
        catalogPriceResolvePath({
          productId: MISSING_ID,
          unitId: MISSING_ID,
          currency: 'CUP',
          at: soon(1),
        }),
      ],
      ['GET', catalogPricePath(MISSING_ID)],
      ['POST', catalogPricePath(MISSING_ID, 'end')],
    ] as const) {
      const response = await request(method, path, method === 'GET' ? {} : { body: {} });
      expect(response.status, `${method} ${path}`).toBe(401);
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
    expect((await counts()).prices).toBe(0);
  });

  it('lets a cashier read and an admin read but refuses every write with 403', async () => {
    const owner = await setup();
    const cashier = await createUser(owner, 'carla', 'cashier', CASHIER_PASSWORD);
    const admin = await createUser(owner, 'marta', 'admin', MANAGER_PASSWORD);
    const catalog = await withCatalog(owner);
    const price = await setPrice(owner, priceBody(catalog));

    for (const cookie of [cashier, admin]) {
      const lists = await request('GET', CATALOG_PATHS.priceLists, { cookie });
      expect(lists.status).toBe(200);
      const page = await request('GET', `${CATALOG_PATHS.prices}?priceListId=${catalog.list.id}`, {
        cookie,
      });
      expect(page.status).toBe(200);
      expect((page.body as PriceListPricesResponse).prices).toHaveLength(1);
      const one = await request('GET', catalogPricePath(price.id), { cookie });
      expect(one.status).toBe(200);
      const resolved = await request(
        'GET',
        catalogPriceResolvePath({
          productId: catalog.product.id,
          unitId: catalog.unidad,
          currency: 'CUP',
          at: soon(2),
        }),
        { cookie },
      );
      expect(resolved.status).toBe(200);
    }

    const before = await counts();
    for (const cookie of [cashier, admin]) {
      const writes = [
        await request('POST', CATALOG_PATHS.priceLists, { cookie, body: { name: 'Otra' } }),
        await request('PATCH', catalogPriceListPath(catalog.list.id), {
          cookie,
          body: { name: 'Renombrada' },
        }),
        await request('POST', catalogPriceListDefaultPath(catalog.second.id), {
          cookie,
          body: {},
        }),
        await request('POST', catalogPriceListPath(catalog.second.id, 'deactivate'), {
          cookie,
          body: {},
        }),
        await request('POST', CATALOG_PATHS.prices, {
          cookie,
          body: priceBody(catalog, { validFrom: soon(3) }),
        }),
        await request('POST', catalogPricePath(price.id, 'end'), {
          cookie,
          body: { validTo: soon(4) },
        }),
      ];
      for (const write of writes) {
        expect(write.status).toBe(403);
        expect(errorOf(write).code).toBe('FORBIDDEN');
        expect(errorOf(write).message).toBe(CATALOG_ERROR_MESSAGES.forbidden);
      }
    }
    expect(await counts()).toEqual(before);
  });
});
