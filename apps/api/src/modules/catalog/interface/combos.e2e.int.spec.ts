import {
  API_V1_BASE_PATH,
  CATALOG_ERROR_MESSAGES,
  CATALOG_PATHS,
  CATALOG_VALIDATION_MESSAGES,
  IDENTITY_PATHS,
  catalogProductComboPath,
  catalogProductPath,
  type ApiErrorEnvelope,
  type ComboResponse,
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
 * The components of a combo over real HTTP on a real PostgreSQL (S32, S33), with
 * the limited application role the integration harness provisions.
 *
 * The list is replaced as a whole, so every case here is a `PUT` of the complete
 * list and a `GET` of what is stored: the round trip and its order, every rule of
 * S32 with the exact Spanish message and the stored data unchanged, the audit row
 * that keeps the old and the new list in the same transaction, the no-op of
 * repeating the stored list, and a deactivated component reported with
 * `isActive: false` instead of disappearing (S33).
 *
 * One installation holds exactly one business (`business_single_install_unique`),
 * so an id of another business cannot be created here: an id that is not a row of
 * the session's business answers the same `404` as one that never existed.
 */
const COOKIE_NAME = 'mipyme_session';
const OWNER_BODY = {
  businessName: 'Bodega La Esquina',
  ownerFullName: 'Ana Pérez',
  username: 'ana',
  password: 'frase segura 123',
};
const CASHIER_PASSWORD = 'clave cajera 123';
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

function errorOf(response: HttpResponse): ApiErrorEnvelope['error'] {
  return (response.body as ApiErrorEnvelope).error;
}

/** One variant, with its state action (S30); the contract has no path helper. */
function variantPath(variantId: string, action: 'deactivate' | 'reactivate'): string {
  return `${API_V1_BASE_PATH}/catalog/variants/${encodeURIComponent(variantId)}/${action}`;
}

async function createUnit(
  cookie: string,
  name: string,
  symbol: string,
): Promise<UnitResponse['unit']> {
  const response = await request('POST', CATALOG_PATHS.units, { cookie, body: { name, symbol } });
  expect(response.status).toBe(201);
  return (response.body as UnitResponse).unit;
}

async function createProduct(
  cookie: string,
  body: {
    sku: string;
    name: string;
    baseUnitId: string;
    type?: 'stockable' | 'service' | 'combo';
    soldByWeight?: boolean;
  },
): Promise<ProductResponse['product']> {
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
  return (response.body as ProductResponse).product;
}

async function createVariant(
  cookie: string,
  productId: string,
  body: { sku: string; name: string; attributes: Record<string, string> },
): Promise<VariantResponse['variant']> {
  const response = await request(
    'POST',
    `${API_V1_BASE_PATH}/catalog/products/${encodeURIComponent(productId)}/variants`,
    { cookie, body },
  );
  expect(response.status).toBe(201);
  return (response.body as VariantResponse).variant;
}

async function putCombo(cookie: string, productId: string, body: unknown): Promise<HttpResponse> {
  return await request('PUT', catalogProductComboPath(productId), { cookie, body });
}

async function getCombo(cookie: string, productId: string): Promise<HttpResponse> {
  return await request('GET', catalogProductComboPath(productId), { cookie });
}

async function counts(): Promise<{
  products: number;
  variants: number;
  components: number;
  audit: number;
}> {
  const rows = await target?.query<{
    products: number;
    variants: number;
    components: number;
    audit: number;
  }>(
    `select (select count(*)::int from catalog_product) as products,
            (select count(*)::int from catalog_variant) as variants,
            (select count(*)::int from catalog_combo_component) as components,
            (select count(*)::int from catalog_audit_log) as audit`,
  );
  const row = rows?.rows[0];
  if (row === undefined) {
    throw new Error('no se pudo contar el catálogo');
  }
  return row;
}

async function comboAuditRows(
  targetId: string,
): Promise<readonly { event: string; old_values: unknown; new_values: unknown }[]> {
  const rows = await target?.query<{ event: string; old_values: unknown; new_values: unknown }>(
    `select event, old_values, new_values
       from catalog_audit_log
      where target_id = $1 and event = 'combo_components_replaced'
      order by occurred_at, event`,
    [targetId],
  );
  return rows?.rows ?? [];
}

async function storedComponents(
  comboId: string,
): Promise<
  readonly { product: string; variant: string | null; quantity: string; position: number }[]
> {
  const rows = await target?.query<{
    product: string;
    variant: string | null;
    quantity: string;
    position: number;
  }>(
    `select component_product_id as product,
            component_variant_id as variant,
            quantity::text as quantity,
            position
       from catalog_combo_component
      where combo_product_id = $1
      order by position`,
    [comboId],
  );
  return rows?.rows ?? [];
}

/** A combo, a plain stockable product, a product with two variants and more. */
async function withCatalog(owner: string) {
  const unidad = await createUnit(owner, 'Unidad', 'u');
  const combo = await createProduct(owner, {
    sku: 'COMBO-001',
    name: 'Combo desayuno',
    baseUnitId: unidad.id,
    type: 'combo',
  });
  const agua = await createProduct(owner, {
    sku: 'AGUA-001',
    name: 'Agua',
    baseUnitId: unidad.id,
  });
  const camisa = await createProduct(owner, {
    sku: 'CAM-001',
    name: 'Camisa',
    baseUnitId: unidad.id,
  });
  const corte = await createProduct(owner, {
    sku: 'SRV-001',
    name: 'Corte de pelo',
    baseUnitId: unidad.id,
    type: 'service',
  });
  const queso = await createProduct(owner, {
    sku: 'QUESO-001',
    name: 'Queso',
    baseUnitId: unidad.id,
    soldByWeight: true,
  });
  const merienda = await createProduct(owner, {
    sku: 'COMBO-002',
    name: 'Combo merienda',
    baseUnitId: unidad.id,
    type: 'combo',
  });
  const camisaM = await createVariant(owner, camisa.id, {
    sku: 'CAM-M',
    name: 'M',
    attributes: { Talla: 'M' },
  });
  const camisaL = await createVariant(owner, camisa.id, {
    sku: 'CAM-L',
    name: 'L',
    attributes: { Talla: 'L' },
  });
  const gorra = await createProduct(owner, {
    sku: 'GORRA-001',
    name: 'Gorra',
    baseUnitId: unidad.id,
  });
  const gorraRoja = await createVariant(owner, gorra.id, {
    sku: 'GORRA-ROJA',
    name: 'Roja',
    attributes: { Color: 'Roja' },
  });

  return {
    unidad,
    combo,
    agua,
    camisa,
    corte,
    queso,
    merienda,
    camisaM,
    camisaL,
    gorra,
    gorraRoja,
  };
}

describe('the component list of a combo over HTTP (S32, S33)', () => {
  it('replaces the whole list, reads it back in order and audits the old and the new one', async () => {
    const owner = await setup();
    const { combo, agua, camisa, camisaM, queso } = await withCatalog(owner);

    const first = await putCombo(owner, combo.id, {
      components: [
        { productId: agua.id, variantId: null, quantity: '2' },
        { productId: camisa.id, variantId: camisaM.id, quantity: '1' },
        { productId: queso.id, variantId: null, quantity: '0.5' },
      ],
    });
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('no-store');
    const created = (first.body as ComboResponse).combo;
    expect(created).toEqual({
      productId: combo.id,
      components: [
        {
          productId: agua.id,
          variantId: null,
          quantity: '2',
          name: 'Agua',
          sku: 'AGUA-001',
          isActive: true,
        },
        {
          productId: camisa.id,
          variantId: camisaM.id,
          quantity: '1',
          name: 'M',
          sku: 'CAM-M',
          isActive: true,
        },
        {
          productId: queso.id,
          variantId: null,
          quantity: '0.5',
          name: 'Queso',
          sku: 'QUESO-001',
          isActive: true,
        },
      ],
    });

    // The read is the same thing, and the order of the request is the order stored.
    const read = await getCombo(owner, combo.id);
    expect(read.status).toBe(200);
    expect(read.headers.get('cache-control')).toBe('no-store');
    expect((read.body as ComboResponse).combo).toEqual(created);
    expect(await storedComponents(combo.id)).toEqual([
      { product: agua.id, variant: null, quantity: '2.0000', position: 0 },
      { product: camisa.id, variant: camisaM.id, quantity: '1.0000', position: 1 },
      { product: queso.id, variant: null, quantity: '0.5000', position: 2 },
    ]);

    // S32, S33: the first replacement has no previous list to keep.
    expect(await comboAuditRows(combo.id)).toEqual([
      {
        event: 'combo_components_replaced',
        old_values: null,
        new_values: {
          components: JSON.stringify([
            { productId: agua.id, variantId: null, quantity: '2' },
            { productId: camisa.id, variantId: camisaM.id, quantity: '1' },
            { productId: queso.id, variantId: null, quantity: '0.5' },
          ]),
        },
      },
    ]);

    // Replacing the list again deletes the previous rows and writes one audit row.
    const second = await putCombo(owner, combo.id, {
      components: [{ productId: agua.id, variantId: null, quantity: '3' }],
    });
    expect(second.status).toBe(200);
    expect(await storedComponents(combo.id)).toEqual([
      { product: agua.id, variant: null, quantity: '3.0000', position: 0 },
    ]);
    const trail = await comboAuditRows(combo.id);
    expect(trail).toHaveLength(2);
    expect(trail[1]).toEqual({
      event: 'combo_components_replaced',
      old_values: {
        components: JSON.stringify([
          { productId: agua.id, variantId: null, quantity: '2' },
          { productId: camisa.id, variantId: camisaM.id, quantity: '1' },
          { productId: queso.id, variantId: null, quantity: '0.5' },
        ]),
      },
      new_values: {
        components: JSON.stringify([{ productId: agua.id, variantId: null, quantity: '3' }]),
      },
    });
  });

  it('answers an empty list for a combo that has none yet', async () => {
    const owner = await setup();
    const { combo } = await withCatalog(owner);

    const read = await getCombo(owner, combo.id);
    expect(read.status).toBe(200);
    expect((read.body as ComboResponse).combo).toEqual({ productId: combo.id, components: [] });
    expect(await comboAuditRows(combo.id)).toEqual([]);
  });

  it('writes nothing when the request repeats the stored list', async () => {
    const owner = await setup();
    const { combo, agua, camisa, camisaM } = await withCatalog(owner);
    const list = [
      { productId: agua.id, variantId: null, quantity: '2' },
      { productId: camisa.id, variantId: camisaM.id, quantity: '1' },
    ];
    expect((await putCombo(owner, combo.id, { components: list })).status).toBe(200);
    const before = await counts();
    const rowsBefore = await storedComponents(combo.id);

    // The same components with the decimal the column pads, in the same order.
    const repeated = await putCombo(owner, combo.id, {
      components: [
        { productId: agua.id, variantId: null, quantity: '2.0000' },
        { productId: camisa.id, variantId: camisaM.id, quantity: '1.0' },
      ],
    });

    expect(repeated.status).toBe(200);
    expect(await counts()).toEqual(before);
    expect(await storedComponents(combo.id)).toEqual(rowsBefore);
  });

  it('refuses the list of a product that is not a combo, changing nothing (S14, S32)', async () => {
    const owner = await setup();
    const { agua } = await withCatalog(owner);
    const before = await counts();

    for (const response of [
      await putCombo(owner, agua.id, {
        components: [{ productId: agua.id, variantId: null, quantity: '1' }],
      }),
      await getCombo(owner, agua.id),
    ]) {
      expect(response.status).toBe(409);
      expect(errorOf(response).code).toBe('CONFLICT');
      expect(errorOf(response).message).toBe(CATALOG_ERROR_MESSAGES.notAComboProduct);
      expect(errorOf(response).fieldErrors).toEqual([
        { field: 'components', message: CATALOG_ERROR_MESSAGES.notAComboProduct },
      ]);
    }
    expect(await counts()).toEqual(before);
  });

  it('refuses every broken list with its own message and stores nothing', async () => {
    const owner = await setup();
    const { combo, agua, camisa, camisaM, merienda, gorraRoja } = await withCatalog(owner);
    const before = await counts();

    const tooMany = Array.from({ length: 51 }, () => ({
      productId: agua.id,
      variantId: null,
      quantity: '1',
    }));
    const cases: readonly {
      readonly name: string;
      readonly components: unknown;
      readonly status: number;
      readonly message: string;
      readonly field?: string;
    }[] = [
      {
        name: 'sin componentes',
        components: [],
        status: 400,
        message: CATALOG_ERROR_MESSAGES.comboComponentsRequired,
        field: 'components',
      },
      {
        name: 'más de cincuenta',
        components: tooMany,
        status: 400,
        message: CATALOG_ERROR_MESSAGES.comboComponentsTooMany,
        field: 'components',
      },
      {
        name: 'el combo dentro de sí mismo',
        components: [{ productId: combo.id, variantId: null, quantity: '1' }],
        status: 400,
        message: CATALOG_ERROR_MESSAGES.comboSelfReference,
        field: 'components',
      },
      {
        name: 'otro combo dentro del combo',
        components: [{ productId: merienda.id, variantId: null, quantity: '1' }],
        status: 400,
        message: CATALOG_ERROR_MESSAGES.comboNesting,
        field: 'components',
      },
      {
        name: 'un producto con variantes sin variante',
        components: [{ productId: camisa.id, variantId: null, quantity: '1' }],
        status: 400,
        message: CATALOG_ERROR_MESSAGES.componentVariantRequired,
        field: 'components',
      },
      {
        name: 'una variante en un producto sin variantes',
        components: [{ productId: agua.id, variantId: camisaM.id, quantity: '1' }],
        status: 400,
        message: CATALOG_ERROR_MESSAGES.componentVariantNotAllowed,
        field: 'components',
      },
      {
        name: 'una variante que es de otro producto',
        components: [{ productId: camisa.id, variantId: gorraRoja.id, quantity: '1' }],
        status: 404,
        message: CATALOG_ERROR_MESSAGES.unknownVariant,
      },
      {
        name: 'el mismo par dos veces',
        components: [
          { productId: agua.id, variantId: null, quantity: '1' },
          { productId: agua.id, variantId: null, quantity: '2' },
        ],
        status: 400,
        message: CATALOG_ERROR_MESSAGES.duplicateComboComponent,
        field: 'components',
      },
      {
        name: 'cantidad cero',
        components: [{ productId: agua.id, variantId: null, quantity: '0' }],
        status: 400,
        message: CATALOG_VALIDATION_MESSAGES.quantityNotPositive,
        field: 'quantity',
      },
      {
        name: 'cantidad decimal en un producto por unidades',
        components: [{ productId: agua.id, variantId: null, quantity: '1.5' }],
        status: 400,
        message: CATALOG_ERROR_MESSAGES.invalidQuantity,
        field: 'quantity',
      },
    ];

    for (const testCase of cases) {
      const response = await putCombo(owner, combo.id, { components: testCase.components });
      expect(response.status, testCase.name).toBe(testCase.status);
      const error = errorOf(response);
      if (testCase.status === 400) {
        // A rejected body keeps the neutral envelope message and carries the
        // Spanish sentences in `details` and next to their field.
        expect(error.code, testCase.name).toBe('VALIDATION_ERROR');
        expect(error.details, testCase.name).toContain(testCase.message);
        expect(
          error.fieldErrors?.map((fieldError) => fieldError.message),
          testCase.name,
        ).toContain(testCase.message);
        if (testCase.field !== undefined) {
          expect(
            error.fieldErrors?.map((fieldError) => fieldError.field),
            testCase.name,
          ).toContain(testCase.field);
        }
      } else {
        expect(error.message, testCase.name).toBe(testCase.message);
      }
    }

    // A body that is not a list at all is refused next to the field as well.
    const malformed = await putCombo(owner, combo.id, { components: 'no-es-una-lista' });
    expect(malformed.status).toBe(400);
    expect(errorOf(malformed).details).toEqual([CATALOG_ERROR_MESSAGES.validation]);

    expect(await counts()).toEqual(before);
    expect(await comboAuditRows(combo.id)).toEqual([]);
  });

  it('reports a deactivated component as inactive and keeps it in the list (S33)', async () => {
    const owner = await setup();
    const { combo, agua, camisa, camisaM } = await withCatalog(owner);
    expect(
      (
        await putCombo(owner, combo.id, {
          components: [
            { productId: agua.id, variantId: null, quantity: '1' },
            { productId: camisa.id, variantId: camisaM.id, quantity: '2' },
          ],
        })
      ).status,
    ).toBe(200);
    const rowsBefore = await storedComponents(combo.id);

    expect(
      (
        await request('POST', `${catalogProductPath(agua.id)}/deactivate`, {
          cookie: owner,
          body: {},
        })
      ).status,
    ).toBe(200);
    expect(
      (await request('POST', variantPath(camisaM.id, 'deactivate'), { cookie: owner, body: {} }))
        .status,
    ).toBe(200);

    const read = await getCombo(owner, combo.id);
    expect(read.status).toBe(200);
    expect((read.body as ComboResponse).combo.components).toEqual([
      {
        productId: agua.id,
        variantId: null,
        quantity: '1',
        name: 'Agua',
        sku: 'AGUA-001',
        isActive: false,
      },
      {
        productId: camisa.id,
        variantId: camisaM.id,
        quantity: '2',
        name: 'M',
        sku: 'CAM-M',
        isActive: false,
      },
    ]);
    // Deactivating a component never changes the combo (S33).
    expect(await storedComponents(combo.id)).toEqual(rowsBefore);
  });

  it('answers 404 for an id that is not a row of the business', async () => {
    const owner = await setup();
    const before = await counts();

    for (const response of [
      await getCombo(owner, MISSING_ID),
      await putCombo(owner, MISSING_ID, {
        components: [{ productId: MISSING_ID, variantId: null, quantity: '1' }],
      }),
      await getCombo(owner, 'no-es-un-id'),
    ]) {
      expect(response.status).toBe(404);
      expect(errorOf(response).message).toBe(CATALOG_ERROR_MESSAGES.unknownProduct);
    }
    expect(await counts()).toEqual(before);
  });
});

describe('a component product that stops being sold by weight (S32)', () => {
  it('refuses it while the combo holds a fractional quantity and allows it otherwise', async () => {
    const owner = await setup();
    const { combo, queso } = await withCatalog(owner);
    const stored = await putCombo(owner, combo.id, {
      components: [{ productId: queso.id, variantId: null, quantity: '1.5' }],
    });
    expect(stored.status).toBe(200);
    const before = await counts();

    const refused = await request('PATCH', catalogProductPath(queso.id), {
      cookie: owner,
      body: {
        sku: queso.sku,
        name: queso.name,
        categoryId: null,
        baseUnitId: queso.baseUnitId,
        soldByWeight: false,
      },
    });
    expect(refused.status).toBe(409);
    expect(errorOf(refused).code).toBe('CONFLICT');
    expect(errorOf(refused).message).toBe(CATALOG_ERROR_MESSAGES.fractionalComboQuantity);
    expect(errorOf(refused).fieldErrors).toEqual([
      { field: 'soldByWeight', message: CATALOG_ERROR_MESSAGES.fractionalComboQuantity },
    ]);
    const kept = await target?.query<{ sold_by_weight: boolean }>(
      'select sold_by_weight from catalog_product where id = $1',
      [queso.id],
    );
    expect(kept?.rows[0]?.sold_by_weight).toBe(true);
    expect((await counts()).audit).toBe(before.audit);

    // A whole quantity needs no decimal, so the product may stop being sold by weight.
    const whole = await putCombo(owner, combo.id, {
      components: [{ productId: queso.id, variantId: null, quantity: '2' }],
    });
    expect(whole.status).toBe(200);
    const accepted = await request('PATCH', catalogProductPath(queso.id), {
      cookie: owner,
      body: {
        sku: queso.sku,
        name: queso.name,
        categoryId: null,
        baseUnitId: queso.baseUnitId,
        soldByWeight: false,
      },
    });
    expect(accepted.status).toBe(200);
    expect((accepted.body as ProductResponse).product.soldByWeight).toBe(false);
  });
});

describe('permissions of the combo surface (S33)', () => {
  it('answers 401 without a session on both routes, changing nothing', async () => {
    const owner = await setup();
    const { combo } = await withCatalog(owner);

    const read = await request('GET', catalogProductComboPath(combo.id));
    expect(read.status).toBe(401);
    expect(read.headers.get('cache-control')).toBe('no-store');
    const write = await request('PUT', catalogProductComboPath(combo.id), {
      body: { components: [] },
    });
    expect(write.status).toBe(401);
    expect((await counts()).components).toBe(0);
  });

  it('lets a cashier read the list and refuses the replacement with 403', async () => {
    const owner = await setup();
    const { combo, agua } = await withCatalog(owner);
    expect(
      (
        await putCombo(owner, combo.id, {
          components: [{ productId: agua.id, variantId: null, quantity: '1' }],
        })
      ).status,
    ).toBe(200);

    const created = await request('POST', IDENTITY_PATHS.users, {
      cookie: owner,
      body: {
        fullName: 'Carla Caja',
        username: 'carla',
        role: 'cashier',
        password: CASHIER_PASSWORD,
      },
    });
    expect(created.status).toBe(201);
    expect((created.body as UserResponse).user.role).toBe('cashier');
    const cashier = await loginAs('carla', CASHIER_PASSWORD);

    const read = await getCombo(cashier, combo.id);
    expect(read.status).toBe(200);
    expect((read.body as ComboResponse).combo.components).toHaveLength(1);

    const before = await counts();
    const refused = await putCombo(cashier, combo.id, {
      components: [{ productId: agua.id, variantId: null, quantity: '5' }],
    });
    expect(refused.status).toBe(403);
    expect(errorOf(refused).code).toBe('FORBIDDEN');
    expect(errorOf(refused).message).toBe(CATALOG_ERROR_MESSAGES.forbidden);
    expect(await counts()).toEqual(before);
  });
});
