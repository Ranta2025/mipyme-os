import {
  IDENTITY_PATHS,
  identityUserPath,
  type ApiErrorEnvelope,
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
  runInTransaction,
  type IntegrationDatabase,
  startIntegrationDatabase,
} from '../../../platform/testing/integration-database.test-support';
import { PASSWORD_HASHER, type PasswordHasher } from '../domain/ports/password-hasher.port';

/**
 * Both start orders of the lock pairs of the identity paths (S13, S14, S28,
 * decision 0007).
 *
 * A login and an own password change of the same person need the throttle locks
 * and the user row. The order is throttle first, row afterwards on every path, so
 * neither order of arrival can deadlock: started together, one of them waits and
 * both finish. Every round uses its own username, and a wrong password is only
 * a consequence of the ordering, never of the attempt itself.
 *
 * A logout and a revoking action of the same user need the user row and the
 * session rows, and every path takes the user row first (S28). The windows are
 * fixed with triggers or with the throttle lock, so a deadlock would be
 * deterministic and the test would see the 500 instead of a wait.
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

/**
 * Holds the next password verification of the running API until `release()` is
 * called, and resolves `started` once a request is inside it: the attempt is then
 * in its argon2 call with no unit of work open (S23), which is the window the
 * S28 races are about. Every call after the release goes through untouched.
 */
function holdVerification(hasher: PasswordHasher): {
  readonly started: Promise<void>;
  readonly release: () => void;
} {
  let release: () => void = () => undefined;
  let started: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const wasStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  const verify = hasher.verify.bind(hasher);
  hasher.verify = async (passwordHash: string, password: string) => {
    started();
    await held;
    return await verify(passwordHash, password);
  };
  return { started: wasStarted, release: () => release() };
}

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

describe('a manager reset and a login of the target started together (S19, S23)', () => {
  it('never deadlocks whichever of the two starts first', async () => {
    const owner = await ownerCookie();

    for (let round = 0; round < ROUNDS; round += 1) {
      const { userId, username } = await createCashier(owner, 70 + round);
      const reset = (): Promise<HttpResponse> =>
        request('POST', identityUserPath(userId, 'password'), {
          cookie: owner,
          body: { password: NEW_PASSWORD },
        });

      let attempt: HttpResponse;
      let resetResponse: HttpResponse;
      if (round % 2 === 0) {
        [attempt, resetResponse] = await startBoth(() => loginAs(username, OLD_PASSWORD), reset);
      } else {
        [resetResponse, attempt] = await startBoth(reset, () => loginAs(username, OLD_PASSWORD));
      }

      // The reset hashes before it locks the rows (S23), so whichever gets the
      // lock first, both finish: no 500 and no hang.
      expect(resetResponse.status).toBe(200);
      expect([200, 401]).toContain(attempt.status);
      if (attempt.status === 200) {
        // The reset revokes every session of the target (S13).
        const session = await request('GET', IDENTITY_PATHS.session, {
          cookie: cookieOf(attempt),
        });
        expect(session.status).toBe(401);
      }
      expect((await loginAs(username, NEW_PASSWORD)).status).toBe(200);
    }
  });

  it('answers 429 instead of waiting when another unit holds the throttle lock (S23)', async () => {
    const owner = await ownerCookie();
    const { userId, username } = await createCashier(owner, 90);

    // The throttle of the cashier is taken by another transaction, the way a
    // concurrent attempt of the same bucket holds it. The login must not stand in
    // a queue behind it: S23 refuses it, and nothing of the pool is held while a
    // request waits for a lock.
    const release = await holdThrottleLock(username);
    const startedAt = Date.now();
    const attempt = await loginAs(username, OLD_PASSWORD);
    const elapsed = Date.now() - startedAt;
    await release();

    expect(attempt.status).toBe(429);
    expect(elapsed).toBeLessThan(2_000);

    // The refusal did not hold the reset either: the same bucket is free again
    // and the reserved password still works.
    const reset = await request('POST', identityUserPath(userId, 'password'), {
      cookie: owner,
      body: { password: NEW_PASSWORD },
    });
    expect(reset.status).toBe(200);
    expect((await loginAs(username, NEW_PASSWORD)).status).toBe(200);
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

/**
 * Holds the logout right before its audit insert, after the session row is
 * already locked: the window in which the old order waited for the user row.
 */
async function holdLogoutAudit(): Promise<void> {
  await db.query(
    `create function "${db.schema}".hold_logout_audit() returns trigger language plpgsql
       as $$ begin if new.event = 'logout' then perform pg_sleep(1); end if; return new; end $$`,
  );
  await db.query(
    `create trigger hold_logout_audit before insert on "${db.schema}".identity_audit_log
       for each row execute function "${db.schema}".hold_logout_audit()`,
  );
}

/** Waits until this run's logout is inside the trigger, holding its row locks. */
async function logoutIsHeld(): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const held = await db.query(
      `select 1
         from pg_stat_activity a
         join pg_locks l on l.pid = a.pid and l.granted
         join pg_class c on c.oid = l.relation
         join pg_namespace n on n.oid = c.relnamespace
        where a.datname = current_database()
          and a.application_name = 'mipyme-os-api'
          and a.wait_event = 'PgSleep'
          and n.nspname = $1
          and c.relname = 'identity_session'`,
      [db.schema],
    );
    if ((held.rowCount ?? 0) > 0) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('el logout nunca llegó a su registro de auditoría');
}

/**
 * Takes the throttle lock of a username from another connection and keeps it
 * until the returned handle is awaited, the way a concurrent attempt of the same
 * bucket holds it. The handle resolves once the lock is really taken.
 */
async function holdThrottleLock(username: string): Promise<() => Promise<void>> {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let acquired: () => void = () => undefined;
  const isAcquired = new Promise<void>((resolve) => {
    acquired = resolve;
  });

  const holder = db.unitOfWork.run(async () => {
    await runInTransaction(
      db.unitOfWork,
      `select pg_advisory_xact_lock(hashtextextended('identity_login:username:${username}', 0))`,
    );
    acquired();
    await held;
  });
  await isAcquired;

  return async () => {
    release();
    await holder;
  };
}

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

describe('a logout and a revoking action started together (S28)', () => {
  it('does not deadlock when the logout already holds the session row', async () => {
    const owner = await ownerCookie();
    const { userId, username } = await createCashier(owner, 40);
    const cashier = cookieOf(await loginAs(username, OLD_PASSWORD));
    await holdLogoutAudit();

    // The logout is inside its audit insert (holding the session row) when the
    // deactivation starts and takes the user row: the two orders of the old code
    // close the cycle here.
    const logout = request('POST', IDENTITY_PATHS.logout, { cookie: cashier });
    await logoutIsHeld();
    const off = await request('POST', identityUserPath(userId, 'deactivate'), { cookie: owner });
    const ended = await logout;

    expect([ended.status, off.status]).toEqual([200, 200]);
    await expect(leftoverSessions(userId)).resolves.toBe(0);
    const audit = await db.query<{ event: string }>(
      `select event from identity_audit_log
        where event in ('logout', 'user_deactivated') order by occurred_at`,
    );
    expect(audit.rows.map((row) => row.event)).toEqual(['logout', 'user_deactivated']);
  });

  it('never deadlocks and leaves no session, whichever of the two starts first', async () => {
    const owner = await ownerCookie();

    for (let round = 0; round < 4; round += 1) {
      const { userId, username } = await createCashier(owner, 50 + round);
      const cashier = cookieOf(await loginAs(username, OLD_PASSWORD));
      const logout = (): Promise<HttpResponse> =>
        request('POST', IDENTITY_PATHS.logout, { cookie: cashier });
      // Even rounds revoke with a deactivation, odd rounds with a password reset.
      const revoke = (): Promise<HttpResponse> =>
        round % 2 === 0
          ? request('POST', identityUserPath(userId, 'deactivate'), { cookie: owner })
          : request('POST', identityUserPath(userId, 'password'), {
              cookie: owner,
              body: { password: NEW_PASSWORD },
            });

      let ended: HttpResponse;
      let revoked: HttpResponse;
      if (round < 2) {
        [revoked, ended] = await startBoth(revoke, logout);
      } else {
        [ended, revoked] = await startBoth(logout, revoke);
      }

      // A wait is fine; a 500 or a hang is not (S28). An already ended session
      // answers 401, a logout that got there first answers 200.
      expect(revoked.status).toBe(200);
      expect([200, 401]).toContain(ended.status);
      await expect(leftoverSessions(userId)).resolves.toBe(0);
    }
  });

  /** Sessions of the user that are still usable: the answer S28 fixes at zero. */
  async function leftoverSessions(userId: string): Promise<number> {
    const { rows } = await db.query<{ total: number }>(
      'select count(*)::int as total from identity_session where user_id = $1 and revoked_at is null',
      [userId],
    );
    return rows[0]?.total ?? -1;
  }
});

describe('a deactivation during the own password change (S28)', () => {
  it('answers 401 like any ended session instead of 500', async () => {
    const owner = await ownerCookie();
    const { userId, username } = await createCashier(owner, 60);
    const current = cookieOf(await loginAs(username, OLD_PASSWORD));

    // The change is held inside its password verification — no transaction and no
    // connection open (S23) — while the deactivation commits. The row it locks
    // afterwards is inactive, so the proof is of state that no longer exists.
    const verification = holdVerification(app.app.get<PasswordHasher>(PASSWORD_HASHER));
    const change = request('POST', IDENTITY_PATHS.ownPassword, {
      cookie: current,
      body: { currentPassword: OLD_PASSWORD, newPassword: NEW_PASSWORD },
    });
    await verification.started;
    const off = await request('POST', identityUserPath(userId, 'deactivate'), { cookie: owner });
    verification.release();
    const changed = await change;

    expect(off.status).toBe(200);
    expect(changed.status).toBe(401);
    expect((changed.body as ApiErrorEnvelope).error.code).toBe('UNAUTHORIZED');
    // Nothing of the change survived: no audit row, the old password still works
    // and no session of that user is usable.
    const audit = await db.query<{ total: number }>(
      `select count(*)::int as total from identity_audit_log
        where event = 'own_password_changed' and target_user_id = $1`,
      [userId],
    );
    expect(audit.rows[0]?.total).toBe(0);
    const reactivate = await request('POST', identityUserPath(userId, 'reactivate'), {
      cookie: owner,
    });
    expect(reactivate.status).toBe(200);
    expect((await loginAs(username, OLD_PASSWORD)).status).toBe(200);
    const sessions = await db.query<{ total: number }>(
      'select count(*)::int as total from identity_session where user_id = $1 and revoked_at is null',
      [userId],
    );
    // The login of the last check created one live session; the change created none.
    expect(sessions.rows[0]?.total).toBe(1);
  });
});
