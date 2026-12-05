import {
  API_V1_BASE_PATH,
  CATALOG_PATHS,
  IDENTITY_PATHS,
  INVENTORY_PATHS,
  inventoryDocumentPath,
  inventoryKardexPath,
  type ApiErrorEnvelope,
  type AssignableUserRole,
  type BranchListResponse,
  type CreateStockDocumentRequest,
  type InventorySettingsResponse,
  type ProductResponse,
  type StockDocumentResponse,
  type UnitResponse,
  type UserResponse,
  type VariantResponse,
  type WarehouseListResponse,
  type WarehouseResponse,
} from '@mipyme-os/contracts';
import {
  bootTestApp,
  getJson,
  testConfig,
  type HttpResponse,
  type TestApp,
} from '../../../platform/testing/app-harness.test-support';
import {
  startIntegrationDatabase,
  type IntegrationDatabase,
} from '../../../platform/testing/integration-database.test-support';

/**
 * Harness of the inventory integration suites (S17-S24).
 *
 * Every run gets its own throwaway schema and its own limited login role — the one the
 * booted API connects with — so the suites exercise the real privilege surface of the
 * deployment. This module holds what the four suites share: the owner and the users of
 * each role, a branch, units, products, warehouses and the documents of the block, plus
 * the row counts a rejected request must leave untouched.
 *
 * A rejected request is asserted by the caller: the harness only counts what is stored,
 * so a test can say "these numbers did not move" without a query of its own.
 */
const COOKIE_NAME = 'mipyme_session';

/** An id of no row of the installation: the same answer as an id of another business. */
export const MISSING_ID = '00000000-0000-4000-8000-000000000000';

export const OWNER_BODY = {
  businessName: 'Bodega La Esquina',
  ownerFullName: 'Ana Pérez',
  username: 'ana',
  password: 'frase segura 123',
};

export const CASHIER_PASSWORD = 'clave cajera 123';
export const MANAGER_PASSWORD = 'clave gerente 123';
export const WAREHOUSE_PASSWORD = 'clave almacén 123';

export interface InventoryCounts {
  readonly warehouses: number;
  readonly settings: number;
  readonly balances: number;
  readonly layers: number;
  readonly kardex: number;
  readonly documents: number;
  readonly lines: number;
  readonly counters: number;
  readonly audit: number;
  readonly outbox: number;
}

export interface InventoryHarness {
  readonly app: TestApp;
  readonly target: IntegrationDatabase;
  readonly request: (
    method: string,
    path: string,
    options?: { body?: unknown; cookie?: string },
  ) => Promise<HttpResponse>;
  readonly setupOwner: () => Promise<string>;
  readonly createUser: (
    owner: string,
    username: string,
    role: AssignableUserRole,
    password: string,
  ) => Promise<string>;
  readonly branches: (cookie: string) => Promise<BranchListResponse['branches']>;
  readonly mainBranch: (cookie: string) => Promise<string>;
  readonly createBranch: (cookie: string, name: string) => Promise<string>;
  readonly createUnit: (cookie: string, name: string, symbol: string) => Promise<string>;
  readonly createProduct: (
    cookie: string,
    body: {
      readonly sku: string;
      readonly name: string;
      readonly baseUnitId: string;
      readonly soldByWeight?: boolean;
      readonly type?: 'stockable' | 'service' | 'combo';
    },
  ) => Promise<ProductResponse['product']>;
  readonly createVariant: (
    cookie: string,
    productId: string,
    sku: string,
    name: string,
  ) => Promise<VariantResponse['variant']>;
  readonly createWarehouse: (
    cookie: string,
    branchId: string,
    name: string,
  ) => Promise<WarehouseResponse['warehouse']>;
  readonly warehouses: (cookie: string) => Promise<WarehouseListResponse['warehouses']>;
  readonly postDocument: (
    cookie: string,
    body: CreateStockDocumentRequest,
  ) => Promise<HttpResponse>;
  /** `POST /inventory/documents/:documentId/reversal` (S21). */
  readonly postReversal: (
    cookie: string,
    documentId: string,
    reason: string | null,
  ) => Promise<HttpResponse>;
  /** `PUT /inventory/settings` (S23), owner only. */
  readonly setNegativeStock: (cookie: string, allowNegativeStock: boolean) => Promise<void>;
  readonly documents: (cookie: string, query?: Record<string, string>) => Promise<unknown>;
  readonly kardex: (
    cookie: string,
    query?: { limit?: number; cursor?: string; documentId?: string },
  ) => Promise<unknown>;
  readonly counts: () => Promise<InventoryCounts>;
  readonly close: () => Promise<void>;
}

export function errorOf(response: HttpResponse): ApiErrorEnvelope['error'] {
  return (response.body as ApiErrorEnvelope).error;
}

export function cookieOf(response: HttpResponse): string {
  const header = response.headers
    .getSetCookie()
    .find((candidate) => candidate.startsWith(`${COOKIE_NAME}=`));
  if (header === undefined) {
    throw new Error('la respuesta no trae la cookie de sesión');
  }
  return header.split(';')[0] ?? '';
}

export async function bootInventoryHarness(): Promise<InventoryHarness> {
  const target = await startIntegrationDatabase();
  await target.migrate();
  const app = await bootTestApp(
    testConfig({ databaseUrl: target.databaseUrl, loginMaxFailures: 100, logLevel: 'error' }),
  );

  const request = async (
    method: string,
    path: string,
    options: { body?: unknown; cookie?: string } = {},
  ): Promise<HttpResponse> =>
    await getJson(`${app.baseUrl}${path}`, {
      method,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      headers: {
        'content-type': 'application/json',
        ...(options.cookie === undefined ? {} : { cookie: options.cookie }),
      },
    });

  const setupOwner = async (): Promise<string> => {
    const response = await request('POST', IDENTITY_PATHS.setup, { body: OWNER_BODY });
    if (response.status !== 201) {
      throw new Error(`el setup de la instalación respondió ${response.status}`);
    }
    return cookieOf(response);
  };

  const loginAs = async (username: string, password: string): Promise<string> => {
    const response = await request('POST', IDENTITY_PATHS.login, { body: { username, password } });
    if (response.status !== 200) {
      throw new Error(`el login de ${username} respondió ${response.status}`);
    }
    return cookieOf(response);
  };

  const createUser = async (
    owner: string,
    username: string,
    role: AssignableUserRole,
    password: string,
  ): Promise<string> => {
    const created = await request('POST', IDENTITY_PATHS.users, {
      cookie: owner,
      body: { fullName: `Persona ${username}`, username, role, password },
    });
    if (created.status !== 201) {
      throw new Error(`crear el usuario ${username} respondió ${created.status}`);
    }
    if ((created.body as UserResponse).user.role !== role) {
      throw new Error(`el usuario ${username} no quedó con el rol ${role}`);
    }
    return await loginAs(username, password);
  };

  const branches = async (cookie: string): Promise<BranchListResponse['branches']> => {
    const response = await request('GET', IDENTITY_PATHS.branches, { cookie });
    if (response.status !== 200) {
      throw new Error(`la lista de sucursales respondió ${response.status}`);
    }
    return (response.body as BranchListResponse).branches;
  };

  const mainBranch = async (cookie: string): Promise<string> => {
    const branch = (await branches(cookie)).find((candidate) => candidate.isMain);
    if (branch === undefined) {
      throw new Error('la instalación no tiene sucursal principal');
    }
    return branch.id;
  };

  const createBranch = async (cookie: string, name: string): Promise<string> => {
    const response = await request('POST', IDENTITY_PATHS.branches, {
      cookie,
      body: { name, address: null, phone: null },
    });
    if (response.status !== 201) {
      throw new Error(`crear la sucursal ${name} respondió ${response.status}`);
    }
    return (response.body as { branch: { id: string } }).branch.id;
  };

  const createUnit = async (cookie: string, name: string, symbol: string): Promise<string> => {
    const response = await request('POST', CATALOG_PATHS.units, {
      cookie,
      body: { name, symbol },
    });
    if (response.status !== 201) {
      throw new Error(`crear la unidad ${name} respondió ${response.status}`);
    }
    return (response.body as UnitResponse).unit.id;
  };

  const createProduct = async (
    cookie: string,
    body: {
      readonly sku: string;
      readonly name: string;
      readonly baseUnitId: string;
      readonly soldByWeight?: boolean;
      readonly type?: 'stockable' | 'service' | 'combo';
    },
  ): Promise<ProductResponse['product']> => {
    const response = await request('POST', CATALOG_PATHS.products, {
      cookie,
      body: {
        sku: body.sku,
        name: body.name,
        categoryId: null,
        baseUnitId: body.baseUnitId,
        type: body.type ?? 'stockable',
        soldByWeight: body.soldByWeight ?? false,
      },
    });
    if (response.status !== 201) {
      throw new Error(
        `crear el producto ${body.sku} respondió ${response.status}: ${JSON.stringify(response.body)}`,
      );
    }
    return (response.body as ProductResponse).product;
  };

  const createVariant = async (
    cookie: string,
    productId: string,
    sku: string,
    name: string,
  ): Promise<VariantResponse['variant']> => {
    const response = await request(
      'POST',
      `${API_V1_BASE_PATH}/catalog/products/${productId}/variants`,
      { cookie, body: { sku, name, attributes: { Talla: name } } },
    );
    if (response.status !== 201) {
      throw new Error(`crear la variante ${sku} respondió ${response.status}`);
    }
    return (response.body as VariantResponse).variant;
  };

  const createWarehouse = async (
    cookie: string,
    branchId: string,
    name: string,
  ): Promise<WarehouseResponse['warehouse']> => {
    const response = await request('POST', INVENTORY_PATHS.warehouses, {
      cookie,
      body: { branchId, name },
    });
    if (response.status !== 201) {
      throw new Error(`crear el almacén ${name} respondió ${response.status}`);
    }
    return (response.body as WarehouseResponse).warehouse;
  };

  const warehouses = async (cookie: string): Promise<WarehouseListResponse['warehouses']> => {
    const response = await request('GET', INVENTORY_PATHS.warehouses, { cookie });
    if (response.status !== 200) {
      throw new Error(`la lista de almacenes respondió ${response.status}`);
    }
    return (response.body as WarehouseListResponse).warehouses;
  };

  const postDocument = async (
    cookie: string,
    body: CreateStockDocumentRequest,
  ): Promise<HttpResponse> => await request('POST', INVENTORY_PATHS.documents, { cookie, body });

  const postReversal = async (
    cookie: string,
    documentId: string,
    reason: string | null,
  ): Promise<HttpResponse> =>
    await request('POST', inventoryDocumentPath(documentId, 'reversal'), {
      cookie,
      body: { reason },
    });

  const setNegativeStock = async (cookie: string, allowNegativeStock: boolean): Promise<void> => {
    const response = await request('PUT', INVENTORY_PATHS.settings, {
      cookie,
      body: { allowNegativeStock },
    });
    if (response.status !== 200) {
      throw new Error(`cambiar el stock negativo respondió ${response.status}`);
    }
    if (
      (response.body as InventorySettingsResponse).settings.allowNegativeStock !==
      allowNegativeStock
    ) {
      throw new Error('los ajustes no quedaron con el valor pedido');
    }
  };

  const documents = async (
    cookie: string,
    query: Record<string, string> = {},
  ): Promise<unknown> => {
    const search = new URLSearchParams(query).toString();
    const response = await request(
      'GET',
      `${INVENTORY_PATHS.documents}${search === '' ? '' : `?${search}`}`,
      { cookie },
    );
    if (response.status !== 200) {
      throw new Error(`la lista de documentos respondió ${response.status}`);
    }
    return response.body;
  };

  const kardex = async (
    cookie: string,
    query: { limit?: number; cursor?: string; documentId?: string } = {},
  ): Promise<unknown> => {
    const response = await request(
      'GET',
      inventoryKardexPath({
        limit: query.limit,
        cursor: query.cursor,
        documentId: query.documentId,
      }),
      { cookie },
    );
    if (response.status !== 200) {
      throw new Error(`el kardex respondió ${response.status}`);
    }
    return response.body;
  };

  const counts = async (): Promise<InventoryCounts> => {
    if (target === undefined) {
      throw new Error('la base de integración no está levantada');
    }
    const result = await target.query<InventoryCounts>(
      `select (select count(*)::int from inventory_warehouse) as warehouses,
              (select count(*)::int from inventory_settings) as settings,
              (select count(*)::int from inventory_stock_balance) as balances,
              (select count(*)::int from inventory_layer) as layers,
              (select count(*)::int from inventory_kardex) as kardex,
              (select count(*)::int from inventory_document) as documents,
              (select count(*)::int from inventory_document_line) as lines,
              (select count(*)::int from inventory_document_counter) as counters,
              (select count(*)::int from inventory_audit_log) as audit,
              (select count(*)::int from outbox_event) as outbox`,
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error('el conteo de filas no devolvió fila');
    }
    return row;
  };

  return {
    app,
    target,
    request,
    setupOwner,
    createUser,
    branches,
    mainBranch,
    createBranch,
    createUnit,
    createProduct,
    createVariant,
    createWarehouse,
    warehouses,
    postDocument,
    postReversal,
    setNegativeStock,
    documents,
    kardex,
    counts,
    close: async () => {
      await app.close();
      await target.close();
    },
  };
}

/** The document a receipt body builds, so a test only says what it wants to change. */
export function receiptBody(
  warehouseId: string,
  lines: CreateStockDocumentRequest['lines'],
  overrides: Partial<CreateStockDocumentRequest> = {},
): CreateStockDocumentRequest {
  return { warehouseId, type: 'receipt', reason: 'Compra a proveedor', lines, ...overrides };
}

/** One line of a document, with the cost a receipt carries. */
export function line(
  productId: string,
  quantity: string,
  unitCost = '10',
  currency = 'CUP',
  variantId: string | null = null,
): CreateStockDocumentRequest['lines'][number] {
  return { productId, variantId, quantity, unitCost, currency };
}

/** The detail of a posted document, ready to assert. */
export function documentOf(response: HttpResponse): StockDocumentResponse['document'] {
  if (response.status !== 201) {
    throw new Error(`el documento respondió ${response.status}: ${JSON.stringify(response.body)}`);
  }
  return (response.body as StockDocumentResponse).document;
}

/**
 * An exit body (S21): `issue` or `adjustment_out`, always positive quantities and never
 * a cost — the layers decide what the exit costs (S19).
 */
export function exitBody(
  warehouseId: string,
  lines: CreateStockDocumentRequest['lines'],
  type: 'issue' | 'adjustment_out' = 'issue',
  reason: string | null = 'Salida a producción',
): CreateStockDocumentRequest {
  return { warehouseId, type, reason, lines };
}

/** One line of an exit, without a cost pair. */
export function exitLine(
  productId: string,
  quantity: string,
  variantId: string | null = null,
): CreateStockDocumentRequest['lines'][number] {
  return { productId, variantId, quantity };
}
