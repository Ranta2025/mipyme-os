import { CATALOG_PATHS, IDENTITY_PATHS, type CategoryResponse } from '@mipyme-os/contracts';
import pg from 'pg';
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
  postgresErrorCode,
} from '../../../platform/testing/integration-database.test-support';

/**
 * The catalog trail is append-only for the application role (S12, decision 0008).
 *
 * The application connects with a limited login role that holds only `SELECT` and
 * `INSERT` on `catalog_audit_log`, and the migration adds triggers that reject
 * `UPDATE`, `DELETE` and `TRUNCATE` on top. The failure here is the privilege
 * check (`42501`), not the trigger, which is what makes it a defence the session
 * cannot switch off; the triggers keep the owner's own mistakes out.
 *
 * The test connects with the same URL the API uses, so it proves the role the
 * deployment actually runs with.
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

async function request(
  method: string,
  path: string,
  options: { body?: unknown; cookie?: string } = {},
): Promise<HttpResponse> {
  if (app === undefined) {
    throw new Error('la aplicación no está levantada');
  }
  return await getJson(`${app.baseUrl}${path}`, {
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
  return header?.split(';')[0] ?? '';
}

async function failureCode(work: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await work();
    return undefined;
  } catch (error) {
    return postgresErrorCode(error);
  }
}

describe('the catalog audit trail through the application role (S12)', () => {
  it('cannot update or delete a catalog audit row, and the row stays as written', async () => {
    const setup = await request('POST', IDENTITY_PATHS.setup, { body: OWNER_BODY });
    expect(setup.status).toBe(201);
    const owner = cookieOf(setup);

    const created = await request('POST', CATALOG_PATHS.categories, {
      cookie: owner,
      body: { name: 'Bebidas', parentId: null },
    });
    expect(created.status).toBe(201);
    const categoryId = (created.body as CategoryResponse).category.id;

    if (target === undefined) {
      throw new Error('la base de integración no está levantada');
    }
    const client = new pg.Client({ connectionString: target.databaseUrl });
    await client.connect();
    try {
      const read = await client.query<{ total: number }>(
        'select count(*)::int as total from catalog_audit_log where target_id = $1',
        [categoryId],
      );
      expect(read.rows[0]?.total).toBe(1);

      const update = await failureCode(() =>
        client.query(`update catalog_audit_log set event = 'unit_created'`),
      );
      const remove = await failureCode(() => client.query('delete from catalog_audit_log'));
      const truncate = await failureCode(() => client.query('truncate catalog_audit_log'));

      // `42501`: permission denied, before the trigger ever runs.
      expect([update, remove, truncate]).toEqual(['42501', '42501', '42501']);
    } finally {
      await client.end();
    }

    const events = await target.query<{ event: string }>(
      'select event from catalog_audit_log where target_id = $1',
      [categoryId],
    );
    expect(events.rows).toEqual([{ event: 'category_created' }]);
  });
});
