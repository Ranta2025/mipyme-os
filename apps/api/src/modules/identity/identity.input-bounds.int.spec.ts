import {
  IDENTITY_ERROR_MESSAGES,
  IDENTITY_PATHS,
  IDENTITY_VALIDATION_MESSAGES,
  type ApiErrorEnvelope,
} from '@mipyme-os/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  bootTestApp,
  getJson,
  testConfig,
  type HttpResponse,
  type TestApp,
} from '../../platform/testing/app-harness.test-support';
import {
  type IntegrationDatabase,
  startIntegrationDatabase,
} from '../../platform/testing/integration-database.test-support';
import { USERNAME_MAX_LENGTH } from './domain/username';

/**
 * S3, S6, S7, S25: the username of a request is text a stranger chooses, and it
 * used to end up in the audit trail the throttle counts.
 *
 * Three properties are proven here against the real database: a NUL byte or a
 * very long username never turns into a 500 and never reaches the trail (the
 * request is refused as a malformed body), whatever is stored as the username
 * stays bounded, and the answer of a login is the same for an existing user and
 * an unknown one — so none of this lets a client tell accounts apart or write
 * unbounded text into the trail.
 */
const OWNER = {
  businessName: 'Bodega',
  ownerFullName: 'Ana',
  username: 'ana',
  password: 'frase segura 123',
};

let app: TestApp;
let db: IntegrationDatabase;

beforeEach(async () => {
  db = await startIntegrationDatabase();
  await db.migrate();
  app = await bootTestApp(
    testConfig({ databaseUrl: db.databaseUrl, loginMaxFailures: 5, logLevel: 'error' }),
  );
});

afterEach(async () => {
  await app.close();
  await db.close();
});

async function post(path: string, body: unknown): Promise<HttpResponse> {
  return await getJson(`${app.baseUrl}${path}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}

async function failedAuditUsernames(): Promise<readonly string[]> {
  const { rows } = await db.query<{ username: string | null; length: number }>(
    `select username, length(username)::int as length
       from identity_audit_log where event = 'login_failed' order by occurred_at`,
  );
  for (const row of rows) {
    expect(row.length).toBeLessThanOrEqual(USERNAME_MAX_LENGTH);
    expect(row.username ?? '').not.toContain('\u0000');
  }
  return rows.map((row) => row.username ?? '');
}

describe('bounded usernames (S3, S6, S7, S25)', () => {
  it('refuses a NUL byte or an overlong username with 400 instead of truncating it (S25)', async () => {
    await post(IDENTITY_PATHS.setup, OWNER);

    const cases = [
      ['ana\u0000', IDENTITY_VALIDATION_MESSAGES.usernameInvalid],
      ['z'.repeat(USERNAME_MAX_LENGTH + 1), IDENTITY_VALIDATION_MESSAGES.usernameLength],
      ['z'.repeat(90_000), IDENTITY_VALIDATION_MESSAGES.usernameLength],
    ] as const;
    for (const [username, message] of cases) {
      const response = await post(IDENTITY_PATHS.login, { username, password: 'otra clave' });

      expect(response.status).toBe(400);
      expect((response.body as ApiErrorEnvelope).error).toMatchObject({
        code: 'VALIDATION_ERROR',
        message: 'La solicitud tiene datos inválidos.',
        details: [message],
        fieldErrors: [{ field: 'username', message }],
      });
    }

    // The body never became a login attempt: nothing reached the trail the
    // throttle counts, so no unbounded or NUL username was ever stored.
    expect(await failedAuditUsernames()).toEqual([]);
  });

  it('audits a well-formed unknown username inside the limit as usual (S3, S7)', async () => {
    await post(IDENTITY_PATHS.setup, OWNER);

    const response = await post(IDENTITY_PATHS.login, {
      username: 'z'.repeat(USERNAME_MAX_LENGTH),
      password: 'otra clave',
    });

    expect(response.status).toBe(401);
    const audited = await failedAuditUsernames();
    expect(audited).toEqual(['z'.repeat(USERNAME_MAX_LENGTH)]);
  });

  it('refuses an overlong or NUL username at setup with 400 and writes nothing', async () => {
    for (const username of ['z'.repeat(90_000), 'ana\u0000']) {
      const response = await post(IDENTITY_PATHS.setup, { ...OWNER, username });

      expect(response.status).toBe(400);
      expect((response.body as ApiErrorEnvelope).error.code).toBe('VALIDATION_ERROR');
    }

    const { rows } = await db.query<{ businesses: number }>(
      'select count(*)::int as businesses from business',
    );
    expect(rows[0]?.businesses).toBe(0);
  });

  it('refuses a NUL byte in the names of the setup body with 400 instead of a failed insert', async () => {
    for (const body of [
      { ...OWNER, ownerFullName: 'Ana\u0000' },
      { ...OWNER, businessName: 'Bo\u0000dega' },
    ]) {
      const response = await post(IDENTITY_PATHS.setup, body);

      expect(response.status).toBe(400);
      expect((response.body as ApiErrorEnvelope).error).toMatchObject({
        code: 'VALIDATION_ERROR',
        message: 'La solicitud tiene datos inválidos.',
        details: [
          body.ownerFullName === 'Ana\u0000'
            ? IDENTITY_VALIDATION_MESSAGES.ownerFullNameInvalid
            : IDENTITY_VALIDATION_MESSAGES.businessNameInvalid,
        ],
      });
    }

    const { rows } = await db.query<{ businesses: number }>(
      'select count(*)::int as businesses from business',
    );
    expect(rows[0]?.businesses).toBe(0);
  });

  it('answers a wrong password for an unknown user exactly like one for an existing user', async () => {
    await post(IDENTITY_PATHS.setup, OWNER);

    const unknown = await post(IDENTITY_PATHS.login, { username: 'nadie', password: 'otra clave' });
    const existing = await post(IDENTITY_PATHS.login, { username: 'ana', password: 'otra clave' });

    const errorOf = (response: HttpResponse): ApiErrorEnvelope['error'] =>
      (response.body as ApiErrorEnvelope).error;

    expect(unknown.status).toBe(existing.status);
    // The envelope only differs in the request id, which every answer has.
    expect({ code: errorOf(unknown).code, message: errorOf(unknown).message }).toEqual({
      code: errorOf(existing).code,
      message: errorOf(existing).message,
    });
    expect(errorOf(unknown)).toMatchObject({
      code: 'UNAUTHORIZED',
      message: IDENTITY_ERROR_MESSAGES.invalidCredentials,
    });
    expect(errorOf(unknown).details).toBeUndefined();
    expect(await failedAuditUsernames()).toEqual(['nadie', 'ana']);
  });
});
