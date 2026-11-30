import {
  IDENTITY_PATHS,
  identityUserPath,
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
 * Both start orders of the lock pair (S13, S14, decision 0007).
 *
 * A login and an own password change of the same person need the throttle locks
 * and the user row. The order is throttle first, row afterwards on every path, so
 * neither order of arrival can deadlock: started together, one of them waits and
 * both finish. Every round uses its own username, and a wrong password is only
 * a consequence of the ordering, never of the attempt itself.
 */
const COOKIE_NAME = 'mipyme_session';
const OWNER = {
  businessName: 'Bodega La Esquina',
  ownerFullName: 'Ana Pérez',
  username: 'ana',
  password: 'frase segura 123',
};
const OLD_PASSWORD = 'clave cajera 123';
const NEW_PASSWORD = 'clave nueva 456';
const ROUNDS = 4;

let app: TestApp;
let db: IntegrationDatabase;

beforeEach(async () => {
  db = await startIntegrationDatabase();
  await db.migrate();
  app = await bootTestApp(
    testConfig({
      databaseUrl: db.databaseUrl,
      logLevel: 'error',
      // The budget of S3/S22 is proven by its own specs; here it would only turn
      // a round into a 429 and hide the lock order.
      loginMaxFailures: 100,
    }),
  );
});

afterEach(async () => {
  await app.close();
  await db.close();
});

async function request(
  method: string,
  path: string,
  options: { body?: unknown; cookie?: string } = {},
): Promise<HttpResponse> {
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

async function ownerCookie(): Promise<string> {
  return cookieOf(await request('POST', IDENTITY_PATHS.setup, { body: OWNER }));
}

async function createCashier(
  owner: string,
  round: number,
): Promise<{ userId: string; username: string }> {
  const username = `carla${round}`;
  const created = await request('POST', IDENTITY_PATHS.users, {
    cookie: owner,
    body: { fullName: `Carla ${round}`, username, role: 'cashier', password: OLD_PASSWORD },
  });
  expect(created.status).toBe(201);
  return { userId: (created.body as UserResponse).user.id, username };
}

describe('a login and an own password change started together (S13, S14)', () => {
  it('never deadlocks whichever of the two starts first', async () => {
    const owner = await ownerCookie();

    for (let round = 0; round < ROUNDS; round += 1) {
      const { userId, username } = await createCashier(owner, round);
      const current = cookieOf(await loginAs(username, OLD_PASSWORD));

      const ownPassword = (): Promise<HttpResponse> =>
        request('POST', IDENTITY_PATHS.ownPassword, {
          cookie: current,
          body: { currentPassword: OLD_PASSWORD, newPassword: NEW_PASSWORD },
        });
      let attempt: HttpResponse;
      let change: HttpResponse;
      if (round % 2 === 0) {
        [attempt, change] = await startBoth(
          () => loginAs(username, OLD_PASSWORD),
          ownPassword,
        );
      } else {
        [change, attempt] = await startBoth(
          ownPassword,
          () => loginAs(username, OLD_PASSWORD),
        );
      }

      // A wait is fine, a 500 (deadlock, serialisation failure) is not.
      expect(change.status).toBe(200);
      expect([200, 401]).toContain(attempt.status);
      if (attempt.status === 200) {
        // The change keeps its own session and revokes the rest (S13).
        const session = await request('GET', IDENTITY_PATHS.session, {
          cookie: cookieOf(attempt),
        });
        expect(session.status).toBe(401);
      }

      // Back to the old password for the next round, with its own units.
      const back = await request('POST', identityUserPath(userId, 'password'), {
        cookie: owner,
        body: { password: OLD_PASSWORD },
      });
      expect(back.status).toBe(200);
    }
  });
});

describe('a login and a deactivation started together (S13)', () => {
  it('never deadlocks and leaves no usable session', async () => {
    const owner = await ownerCookie();

    for (let round = 0; round < ROUNDS; round += 1) {
      const { userId, username } = await createCashier(owner, round);

      const deactivate = (): Promise<HttpResponse> =>
        request('POST', identityUserPath(userId, 'deactivate'), { cookie: owner });
      let attempt: HttpResponse;
      let off: HttpResponse;
      if (round % 2 === 0) {
        [attempt, off] = await startBoth(
          () => loginAs(username, OLD_PASSWORD),
          deactivate,
        );
      } else {
        [off, attempt] = await startBoth(
          deactivate,
          () => loginAs(username, OLD_PASSWORD),
        );
      }
      const on = await request('POST', identityUserPath(userId, 'reactivate'), {
        cookie: owner,
      });

      expect(off.status).toBe(200);
      expect(on.status).toBe(200);
      expect([200, 401]).toContain(attempt.status);
      if (attempt.status === 200) {
        const session = await request('GET', IDENTITY_PATHS.session, {
          cookie: cookieOf(attempt),
        });
        expect(session.status).toBe(401);
      }
    }
  });
});

/** Login of a cashier on the app under test. */
function loginAs(username: string, password: string): Promise<HttpResponse> {
  return request('POST', IDENTITY_PATHS.login, { body: { username, password } });
}

/**
 * Starts `first` and, once it is on its way, `second`; both are awaited.
 *
 * The stagger is what makes the two start orders deterministic: an even round
 * begins with the login (the order that deadlocked with the old row-then-throttle
 * change), an odd round begins with the revoking action.
 */
async function startBoth<A, B>(
  first: () => Promise<A>,
  second: () => Promise<B>,
): Promise<[A, B]> {
  const startedFirst = first();
  await new Promise((resolve) => setTimeout(resolve, 20));
  return await Promise.all([startedFirst, second()]);
}
