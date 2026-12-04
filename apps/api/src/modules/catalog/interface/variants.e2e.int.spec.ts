import {
  API_V1_BASE_PATH,
  CATALOG_ERROR_MESSAGES,
  CATALOG_PATHS,
  IDENTITY_PATHS,
  catalogBarcodePath,
  catalogProductBarcodesPath,
  catalogProductComboPath,
  catalogProductPath,
  type ApiErrorEnvelope,
  type BarcodeLookupResponse,
  type BarcodeResponse,
  type ProductResponse,
  type UnitResponse,
  type UserResponse,
  type VariantListResponse,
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
 * Variants and their barcodes over real HTTP on a real PostgreSQL (S30, S31,
 * S33), with the limited application role the integration harness provisions.
 *
 * The rules the server decides are proven here: the shared SKU namespace of
 * products and variants (the trigger of migration 0007), the unique attribute
 * combination per product, the variant a barcode must or must not name, the
 * append-only trail of each change, and the permission and cross-business
 * surface. Every rejection asserts the exact Spanish message and that the stored
 * data did not change.
 *
 * One installation holds exactly one business (`business_single_install_unique`),
 * so an id of another business cannot be created here: what this suite proves is
 * that an id that is not a row of the session's business answers the same `404`
 * as one that never existed, which is what the client sees.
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

/** The variants of one product (S30); the contract has no path helper for them. */
function productVariantsPath(productId: string): string {
  return `${API_V1_BASE_PATH}/catalog/products/${encodeURIComponent(productId)}/variants`;
}

/** One variant, with or without its state action (S30). */
function variantPath(variantId: string, action?: 'deactivate' | 'reactivate'): string {
  const base = `${API_V1_BASE_PATH}/catalog/variants/${encodeURIComponent(variantId)}`;
  return action === undefined ? base : `${base}/${action}`;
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
    baseUnitId: string;
    type?: 'stockable' | 'service' | 'combo';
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
  const response = await request('POST', productVariantsPath(productId), { cookie, body });
  expect(response.status).toBe(201);
  return (response.body as VariantResponse).variant;
}

async function counts(): Promise<{
  products: number;
  variants: number;
  barcodes: number;
  audit: number;
}> {
  const rows = await target?.query<{
    products: number;
    variants: number;
    barcodes: number;
    audit: number;
  }>(
    `select (select count(*)::int from catalog_product) as products,
            (select count(*)::int from catalog_variant) as variants,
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

describe('variants over HTTP (S30, S33)', () => {
  it('creates, lists and reads a variant, auditing its new state', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const product = await createProduct(owner, {
      sku: 'CAM-001',
      name: 'Camisa',
      baseUnitId: unidad.id,
    });

    const variant = await createVariant(owner, product.id, {
      sku: ' CAM-M-ROJO ',
      name: ' M / Rojo ',
      attributes: { ' Talla ': ' M ', Color: ' Rojo ' },
    });
    expect(variant).toMatchObject({
      productId: product.id,
      sku: 'CAM-M-ROJO',
      name: 'M / Rojo',
      attributes: { Talla: 'M', Color: 'Rojo' },
      isActive: true,
    });

    const list = await request('GET', productVariantsPath(product.id), { cookie: owner });
    expect(list.status).toBe(200);
    expect(list.headers.get('cache-control')).toBe('no-store');
    expect((list.body as VariantListResponse).variants).toEqual([variant]);

    const one = await request('GET', variantPath(variant.id), { cookie: owner });
    expect(one.status).toBe(200);
    expect((one.body as VariantResponse).variant).toEqual(variant);

    expect(await auditRows(variant.id)).toEqual([
      {
        event: 'variant_created',
        old_values: null,
        new_values: {
          sku: 'CAM-M-ROJO',
          name: 'M / Rojo',
          attributes: '{"Color":"Rojo","Talla":"M"}',
          isActive: true,
        },
      },
    ]);
  });

  it('edits only the fields that changed and writes nothing when nothing changes', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const product = await createProduct(owner, {
      sku: 'CAM-001',
      name: 'Camisa',
      baseUnitId: unidad.id,
    });
    const variant = await createVariant(owner, product.id, {
      sku: 'CAM-M',
      name: 'M',
      attributes: { Talla: 'M' },
    });

    const edited = await request('PATCH', variantPath(variant.id), {
      cookie: owner,
      body: { sku: 'CAM-M', name: 'Talla M', attributes: { Talla: 'M' } },
    });
    expect(edited.status).toBe(200);
    expect((edited.body as VariantResponse).variant).toMatchObject({ name: 'Talla M' });
    expect(await auditRows(variant.id)).toContainEqual({
      event: 'variant_updated',
      old_values: { name: 'M' },
      new_values: { name: 'Talla M' },
    });

    const before = await counts();
    const repeated = await request('PATCH', variantPath(variant.id), {
      cookie: owner,
      body: { sku: 'CAM-M', name: 'Talla M', attributes: { Talla: 'M' } },
    });
    expect(repeated.status).toBe(200);
    expect(await counts()).toMatchObject({ variants: before.variants, audit: before.audit });
  });

  it('deactivates and reactivates it and keeps it readable after the product is deactivated', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const product = await createProduct(owner, {
      sku: 'CAM-001',
      name: 'Camisa',
      baseUnitId: unidad.id,
    });
    const variant = await createVariant(owner, product.id, {
      sku: 'CAM-M',
      name: 'M',
      attributes: { Talla: 'M' },
    });

    const off = await request('POST', variantPath(variant.id, 'deactivate'), {
      cookie: owner,
      body: {},
    });
    expect(off.status).toBe(200);
    expect((off.body as VariantResponse).variant.isActive).toBe(false);
    expect(await auditRows(variant.id)).toContainEqual({
      event: 'variant_deactivated',
      old_values: { isActive: true },
      new_values: { isActive: false },
    });

    const on = await request('POST', variantPath(variant.id, 'reactivate'), {
      cookie: owner,
      body: {},
    });
    expect(on.status).toBe(200);
    expect((on.body as VariantResponse).variant.isActive).toBe(true);

    // S33: deactivating the product keeps its variants, and they stay readable.
    const productOff = await request('POST', catalogProductPath(product.id, 'deactivate'), {
      cookie: owner,
      body: {},
    });
    expect(productOff.status).toBe(200);
    expect((await counts()).variants).toBe(1);
    const one = await request('GET', variantPath(variant.id), { cookie: owner });
    expect(one.status).toBe(200);
    expect((one.body as VariantResponse).variant.isActive).toBe(true);
    const list = await request('GET', productVariantsPath(product.id), { cookie: owner });
    expect(list.status).toBe(200);
    expect((list.body as VariantListResponse).variants).toHaveLength(1);
  });

  it('answers an unknown or malformed variant as 404, changing nothing', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const product = await createProduct(owner, {
      sku: 'CAM-001',
      name: 'Camisa',
      baseUnitId: unidad.id,
    });
    await createVariant(owner, product.id, {
      sku: 'CAM-M',
      name: 'M',
      attributes: { Talla: 'M' },
    });
    const before = await counts();

    for (const path of [variantPath(MISSING_ID), variantPath('no-es-un-id')]) {
      const read = await request('GET', path, { cookie: owner });
      expect(read.status, path).toBe(404);
      expect(errorOf(read).message).toBe(CATALOG_ERROR_MESSAGES.unknownVariant);

      const edited = await request('PATCH', path, {
        cookie: owner,
        body: { sku: 'CAM-L', name: 'L', attributes: { Talla: 'L' } },
      });
      expect(edited.status, path).toBe(404);

      const off = await request('POST', `${path}/deactivate`, { cookie: owner, body: {} });
      expect(off.status, path).toBe(404);
    }
    expect(await counts()).toMatchObject(before);
  });

  it('refuses a variant on a service product with the message next to the kind', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const service = await createProduct(owner, {
      sku: 'SRV-001',
      name: 'Corte de pelo',
      baseUnitId: unidad.id,
      type: 'service',
    });
    const before = await counts();

    const response = await request('POST', productVariantsPath(service.id), {
      cookie: owner,
      body: { sku: 'SRV-M', name: 'M', attributes: { Talla: 'M' } },
    });

    expect(response.status).toBe(400);
    expect(errorOf(response).code).toBe('VALIDATION_ERROR');
    expect(errorOf(response).details).toEqual([
      CATALOG_ERROR_MESSAGES.variantRequiresStockableProduct,
    ]);
    expect(errorOf(response).fieldErrors).toEqual([
      { field: 'type', message: CATALOG_ERROR_MESSAGES.variantRequiresStockableProduct },
    ]);
    expect(await counts()).toMatchObject({ variants: before.variants, audit: before.audit });
  });
});

describe('variant conflicts over HTTP (S30)', () => {
  it('refuses a combination of the same product ignoring case and key order', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const product = await createProduct(owner, {
      sku: 'CAM-001',
      name: 'Camisa',
      baseUnitId: unidad.id,
    });
    await createVariant(owner, product.id, {
      sku: 'CAM-M-ROJO',
      name: 'M / Rojo',
      attributes: { Talla: 'M', Color: 'Rojo' },
    });
    const before = await counts();

    const response = await request('POST', productVariantsPath(product.id), {
      cookie: owner,
      body: {
        sku: 'CAM-M-ROJO-2',
        name: 'Rojo / M',
        attributes: { color: 'rojo', talla: 'm' },
      },
    });

    expect(response.status).toBe(409);
    expect(errorOf(response).message).toBe(CATALOG_ERROR_MESSAGES.duplicateVariantCombination);
    expect(errorOf(response).fieldErrors).toEqual([
      { field: 'attributes', message: CATALOG_ERROR_MESSAGES.duplicateVariantCombination },
    ]);
    expect(await counts()).toMatchObject({ variants: before.variants, audit: before.audit });
  });

  it('shares one SKU namespace with the products, in both directions', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const product = await createProduct(owner, {
      sku: 'CAM-001',
      name: 'Camisa',
      baseUnitId: unidad.id,
    });
    await createVariant(owner, product.id, {
      sku: 'CAM-M',
      name: 'M',
      attributes: { Talla: 'M' },
    });
    const before = await counts();

    // A variant cannot take a product SKU, ignoring case.
    const variantClash = await request('POST', productVariantsPath(product.id), {
      cookie: owner,
      body: { sku: 'cam-001', name: 'L', attributes: { Talla: 'L' } },
    });
    expect(variantClash.status).toBe(409);
    expect(errorOf(variantClash).message).toBe(CATALOG_ERROR_MESSAGES.duplicateSku);
    expect(errorOf(variantClash).fieldErrors).toEqual([
      { field: 'sku', message: CATALOG_ERROR_MESSAGES.duplicateSku },
    ]);

    // A second variant cannot repeat the SKU of the first one either.
    const variantRepeat = await request('POST', productVariantsPath(product.id), {
      cookie: owner,
      body: { sku: 'cam-m', name: 'L', attributes: { Talla: 'L' } },
    });
    expect(variantRepeat.status).toBe(409);
    expect(errorOf(variantRepeat).message).toBe(CATALOG_ERROR_MESSAGES.duplicateSku);

    // And a product cannot take a variant SKU.
    const productClash = await request('POST', CATALOG_PATHS.products, {
      cookie: owner,
      body: {
        sku: 'CAM-M',
        name: 'Otra camisa',
        categoryId: null,
        baseUnitId: unidad.id,
        type: 'stockable',
        soldByWeight: false,
      },
    });
    expect(productClash.status).toBe(409);
    expect(errorOf(productClash).message).toBe(CATALOG_ERROR_MESSAGES.duplicateSku);
    expect(errorOf(productClash).fieldErrors).toEqual([
      { field: 'sku', message: CATALOG_ERROR_MESSAGES.duplicateSku },
    ]);

    expect(await counts()).toMatchObject({
      products: before.products,
      variants: before.variants,
      audit: before.audit,
    });
  });
});

describe('barcodes and variants over HTTP (S31)', () => {
  /** A stockable product with one variant, and a stockable product without any. */
  async function withVariant(owner: string) {
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const caja = await createUnit(owner, 'Caja', 'cj');
    const product = await createProduct(owner, {
      sku: 'CAM-001',
      name: 'Camisa',
      baseUnitId: unidad.id,
    });
    const variant = await createVariant(owner, product.id, {
      sku: 'CAM-M',
      name: 'M',
      attributes: { Talla: 'M' },
    });
    const plain = await createProduct(owner, {
      sku: 'GORRA-001',
      name: 'Gorra',
      baseUnitId: unidad.id,
    });
    return { unidad, caja, product, variant, plain };
  }

  it('requires the variant of a product that has variants and answers it in the lookup', async () => {
    const owner = await setup();
    const { caja, product, variant } = await withVariant(owner);

    const without = await request('POST', catalogProductBarcodesPath(product.id), {
      cookie: owner,
      body: { code: '7501234567890', unitId: null },
    });
    expect(without.status).toBe(400);
    expect(errorOf(without).code).toBe('VALIDATION_ERROR');
    expect(errorOf(without).details).toEqual([CATALOG_ERROR_MESSAGES.barcodeVariantRequired]);
    expect(errorOf(without).fieldErrors).toEqual([
      { field: 'variantId', message: CATALOG_ERROR_MESSAGES.barcodeVariantRequired },
    ]);

    const added = await request('POST', catalogProductBarcodesPath(product.id), {
      cookie: owner,
      body: { code: '7501234567890', variantId: variant.id, unitId: caja.id },
    });
    expect(added.status).toBe(201);
    expect((added.body as BarcodeResponse).barcode).toMatchObject({
      productId: product.id,
      variantId: variant.id,
      unitId: caja.id,
    });

    const lookup = await request('GET', `${CATALOG_PATHS.barcodeLookup}?code=7501234567890`, {
      cookie: owner,
    });
    expect(lookup.status).toBe(200);
    expect(lookup.headers.get('cache-control')).toBe('no-store');
    expect((lookup.body as BarcodeLookupResponse).variant).toEqual(variant);
    expect((lookup.body as BarcodeLookupResponse).product.id).toBe(product.id);
    expect((lookup.body as BarcodeLookupResponse).unit?.id).toBe(caja.id);
  });

  it('refuses a variant on a product without variants and a variant of another product', async () => {
    const owner = await setup();
    const { plain, product, variant } = await withVariant(owner);
    const before = await counts();

    const notAllowed = await request('POST', catalogProductBarcodesPath(plain.id), {
      cookie: owner,
      body: { code: 'GORRA-CODE', variantId: variant.id, unitId: null },
    });
    expect(notAllowed.status).toBe(400);
    expect(errorOf(notAllowed).code).toBe('VALIDATION_ERROR');
    expect(errorOf(notAllowed).details).toEqual([CATALOG_ERROR_MESSAGES.barcodeVariantNotAllowed]);
    expect(errorOf(notAllowed).fieldErrors).toEqual([
      { field: 'variantId', message: CATALOG_ERROR_MESSAGES.barcodeVariantNotAllowed },
    ]);

    // The 404 of an unknown variant is the answer of a product that *has*
    // variants: on a product without any, the refusal is the 400 above, because
    // no variant may be named at all (S31).
    const unknown = await request('POST', catalogProductBarcodesPath(product.id), {
      cookie: owner,
      body: { code: 'CAM-SIN', variantId: MISSING_ID, unitId: null },
    });
    expect(unknown.status).toBe(404);
    expect(errorOf(unknown).message).toBe(CATALOG_ERROR_MESSAGES.unknownVariant);

    // A plain code is still fine on a product without variants.
    const plainCode = await request('POST', catalogProductBarcodesPath(plain.id), {
      cookie: owner,
      body: { code: 'GORRA-CODE', unitId: null },
    });
    expect(plainCode.status).toBe(201);
    expect((plainCode.body as BarcodeResponse).barcode.variantId).toBeNull();

    expect((await counts()).barcodes).toBe(before.barcodes + 1);
  });

  it('still resolves a code that names a deactivated variant, flagged by isActive', async () => {
    const owner = await setup();
    const { product, variant } = await withVariant(owner);
    await request('POST', catalogProductBarcodesPath(product.id), {
      cookie: owner,
      body: { code: 'CAM-M-CODE', variantId: variant.id, unitId: null },
    });
    await request('POST', variantPath(variant.id, 'deactivate'), { cookie: owner, body: {} });

    const lookup = await request('GET', `${CATALOG_PATHS.barcodeLookup}?code=CAM-M-CODE`, {
      cookie: owner,
    });
    expect(lookup.status).toBe(200);
    expect((lookup.body as BarcodeLookupResponse).variant).toMatchObject({
      id: variant.id,
      isActive: false,
    });
  });
});

describe('the first variant of a product with codes or combos (S31, S32)', () => {
  it('refuses it while an active code names no variant, then accepts it (S31)', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const product = await createProduct(owner, {
      sku: 'CAM-001',
      name: 'Camisa',
      baseUnitId: unidad.id,
    });
    const added = await request('POST', catalogProductBarcodesPath(product.id), {
      cookie: owner,
      body: { code: 'CAM-CODE', unitId: null },
    });
    expect(added.status).toBe(201);
    const barcode = (added.body as BarcodeResponse).barcode;
    const before = await counts();

    const refused = await request('POST', productVariantsPath(product.id), {
      cookie: owner,
      body: { sku: 'CAM-M', name: 'M', attributes: { Talla: 'M' } },
    });
    expect(refused.status).toBe(409);
    expect(errorOf(refused).code).toBe('CONFLICT');
    expect(errorOf(refused).message).toBe(CATALOG_ERROR_MESSAGES.variantlessBarcode);
    expect(errorOf(refused).fieldErrors).toEqual([
      { field: 'barcodes', message: CATALOG_ERROR_MESSAGES.variantlessBarcode },
    ]);
    expect(await counts()).toMatchObject({ variants: before.variants, audit: before.audit });
    const stored = await target?.query<{ variant_id: string | null }>(
      'select variant_id from catalog_barcode where id = $1',
      [barcode.id],
    );
    expect(stored?.rows[0]?.variant_id).toBeNull();

    // Decision 0014: the code goes first, and then the product can have variants.
    const off = await request('POST', catalogBarcodePath(barcode.id, 'deactivate'), {
      cookie: owner,
      body: {},
    });
    expect(off.status).toBe(200);
    const variant = await createVariant(owner, product.id, {
      sku: 'CAM-M',
      name: 'M',
      attributes: { Talla: 'M' },
    });
    expect(variant.productId).toBe(product.id);
  });

  it('refuses it while a combo uses the product without a variant, then accepts it (S32)', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const product = await createProduct(owner, {
      sku: 'CAM-001',
      name: 'Camisa',
      baseUnitId: unidad.id,
    });
    const other = await createProduct(owner, {
      sku: 'GORRA-001',
      name: 'Gorra',
      baseUnitId: unidad.id,
    });
    const combo = await createProduct(owner, {
      sku: 'COMBO-001',
      name: 'Combo',
      baseUnitId: unidad.id,
      type: 'combo',
    });
    const stored = await request('PUT', catalogProductComboPath(combo.id), {
      cookie: owner,
      body: { components: [{ productId: product.id, variantId: null, quantity: '1' }] },
    });
    expect(stored.status).toBe(200);
    const before = await counts();

    const refused = await request('POST', productVariantsPath(product.id), {
      cookie: owner,
      body: { sku: 'CAM-M', name: 'M', attributes: { Talla: 'M' } },
    });
    expect(refused.status).toBe(409);
    expect(errorOf(refused).message).toBe(CATALOG_ERROR_MESSAGES.variantlessComboComponent);
    expect(errorOf(refused).fieldErrors).toEqual([
      { field: 'components', message: CATALOG_ERROR_MESSAGES.variantlessComboComponent },
    ]);
    expect(await counts()).toMatchObject({ variants: before.variants, audit: before.audit });

    // Replacing the list with a product that has no variants unblocks the wait.
    const replaced = await request('PUT', catalogProductComboPath(combo.id), {
      cookie: owner,
      body: { components: [{ productId: other.id, variantId: null, quantity: '1' }] },
    });
    expect(replaced.status).toBe(200);
    const variant = await createVariant(owner, product.id, {
      sku: 'CAM-M',
      name: 'M',
      attributes: { Talla: 'M' },
    });
    expect(variant.productId).toBe(product.id);
  });
});

describe('the kind of a product over HTTP (S14)', () => {
  it('refuses an edit that names another kind and keeps the variants of a deactivated product', async () => {
    const owner = await setup();
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const product = await createProduct(owner, {
      sku: 'CAM-001',
      name: 'Camisa',
      baseUnitId: unidad.id,
    });
    await createVariant(owner, product.id, {
      sku: 'CAM-M',
      name: 'M',
      attributes: { Talla: 'M' },
    });
    const before = await target?.query(
      'select id, type, name, sku from catalog_product order by id',
    );

    const response = await request('PATCH', catalogProductPath(product.id), {
      cookie: owner,
      body: {
        sku: 'CAM-001',
        name: 'Camisa',
        categoryId: null,
        baseUnitId: unidad.id,
        soldByWeight: false,
        type: 'service',
      },
    });

    expect(response.status).toBe(409);
    expect(errorOf(response).message).toBe(CATALOG_ERROR_MESSAGES.productTypeChange);
    expect(errorOf(response).fieldErrors).toEqual([
      { field: 'type', message: CATALOG_ERROR_MESSAGES.productTypeChange },
    ]);
    const after = await target?.query(
      'select id, type, name, sku from catalog_product order by id',
    );
    expect(after?.rows).toEqual(before?.rows);
    expect((await counts()).variants).toBe(1);

    // Naming the stored kind is not a change, and the edit goes through.
    const same = await request('PATCH', catalogProductPath(product.id), {
      cookie: owner,
      body: {
        sku: 'CAM-001',
        name: 'Camisa premium',
        categoryId: null,
        baseUnitId: unidad.id,
        soldByWeight: false,
        type: 'stockable',
      },
    });
    expect(same.status).toBe(200);
    expect((same.body as ProductResponse).product).toMatchObject({
      type: 'stockable',
      name: 'Camisa premium',
    });
  });
});

describe('permissions of the variant surface (S33)', () => {
  async function catalogWithVariant(owner: string) {
    const unidad = await createUnit(owner, 'Unidad', 'u');
    const product = await createProduct(owner, {
      sku: 'CAM-001',
      name: 'Camisa',
      baseUnitId: unidad.id,
    });
    const variant = await createVariant(owner, product.id, {
      sku: 'CAM-M',
      name: 'M',
      attributes: { Talla: 'M' },
    });
    return { unidad, product, variant };
  }

  it('answers 401 without a session on every variant route', async () => {
    for (const path of [
      `${API_V1_BASE_PATH}/catalog/products/${MISSING_ID}/variants`,
      variantPath(MISSING_ID),
    ]) {
      const read = await request('GET', path);
      expect(read.status, path).toBe(401);
      expect(read.headers.get('cache-control')).toBe('no-store');
    }
    const write = await request(
      'POST',
      `${API_V1_BASE_PATH}/catalog/variants/${MISSING_ID}/deactivate`,
      {
        body: {},
      },
    );
    expect(write.status).toBe(401);
    expect((await counts()).variants).toBe(0);
  });

  it('lets a cashier read and refuses every write with 403, changing nothing', async () => {
    const owner = await setup();
    const { product, variant } = await catalogWithVariant(owner);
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

    const list = await request('GET', productVariantsPath(product.id), { cookie: cashier });
    expect(list.status).toBe(200);
    const one = await request('GET', variantPath(variant.id), { cookie: cashier });
    expect(one.status).toBe(200);

    const before = await counts();
    const writes = [
      await request('POST', productVariantsPath(product.id), {
        cookie: cashier,
        body: { sku: 'CAM-L', name: 'L', attributes: { Talla: 'L' } },
      }),
      await request('PATCH', variantPath(variant.id), {
        cookie: cashier,
        body: { sku: 'CAM-M', name: 'M', attributes: { Talla: 'M' } },
      }),
      await request('POST', variantPath(variant.id, 'deactivate'), {
        cookie: cashier,
        body: {},
      }),
      await request('POST', variantPath(variant.id, 'reactivate'), {
        cookie: cashier,
        body: {},
      }),
    ];
    for (const write of writes) {
      expect(write.status).toBe(403);
      expect(errorOf(write).code).toBe('FORBIDDEN');
      expect(errorOf(write).message).toBe(CATALOG_ERROR_MESSAGES.forbidden);
    }
    expect(await counts()).toEqual(before);
  });
});
