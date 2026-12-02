import {
  IDENTITY_PATHS,
  identityBranchPath,
  identityUserPath,
  type BranchResponse,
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
 * The lock order of the branch actions (S37, decision 0007).
 *
 * The edit and the two state actions take the **branch row first and the actor
 * row afterwards**. Two writers can meet on the same branch row, or on the
 * actor's user row when the owner deactivates the manager doing the edit. Every
 * pair is started in both orders in a loop, and the fixed-interleaving cases hold
 * the first writer inside its audit insert, so the second one is really waiting
 * on the branch row instead of racing for it: a deadlock would be deterministic
 * and show up as a 500.
 *
 * No admission lock is part of these paths, and no path here touches a branch row
 * after taking a user row, so no cycle exists by construction; the tests pin it.
 */
const COOKIE_NAME = 'mipyme_session';
const OWNER = {
  businessName: 'Bodega La Esquina',
  ownerFullName: 'Ana Pérez',
  username: 'ana',
  password: 'frase segura 123',
};
const ADMIN_PASSWORD = 'clave admin 123';
const ROUNDS = 4;

let app: TestApp;
let db: IntegrationDatabase;

beforeEach(async () => {
  db = await startIntegrationDatabase();
  await db.migrate();
  app = await bootTestApp(
    testConfig({ databaseUrl: db.databaseUrl, logLevel: 'error', loginMaxFailures: 100 }),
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

async function createBranch(owner: string, name: string): Promise<string> {
  const response = await request('POST', IDENTITY_PATHS.branches, {
    cookie: owner,
    body: { name, address: null, phone: null },
  });
  expect(response.status).toBe(201);
  return (response.body as BranchResponse).branch.id;
}

async function createAdmin(owner: string): Promise<{ userId: string; username: string }> {
  const response = await request('POST', IDENTITY_PATHS.users, {
    cookie: owner,
    body: {
      fullName: 'Bea Admin',
      username: 'bea',
      role: 'admin',
      password: ADMIN_PASSWORD,
    },
  });
  expect(response.status).toBe(201);
  const user = (response.body as UserResponse).user;
  return { userId: user.id, username: user.username };
}

async function loginAs(username: string, password: string): Promise<string> {
  return cookieOf(await request('POST', IDENTITY_PATHS.login, { body: { username, password } }));
}

function editBranch(
  cookie: string,
  branchId: string,
  name: string,
): Promise<HttpResponse> {
  return request('PATCH', identityBranchPath(branchId), {
    cookie,
    body: { name, address: null, phone: null },
  });
}

function setBranchActive(
  cookie: string,
  branchId: string,
  action: 'deactivate' | 'reactivate',
): Promise<HttpResponse> {
  return request('POST', identityBranchPath(branchId, action), { cookie });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Starts `first` and, once it is on its way, `second`; both are awaited. */
async function startBoth<A, B>(
  first: () => Promise<A>,
  second: () => Promise<B>,
): Promise<[A, B]> {
  const startedFirst = first();
  await sleep(20);
  return await Promise.all([startedFirst, second()]);
}

interface BranchState {
  readonly name: string;
  readonly is_active: boolean;
}

async function branchState(branchId: string): Promise<BranchState | undefined> {
  const rows = await db.query<BranchState>(
    'select name, is_active from branch where id = $1',
    [branchId],
  );
  return rows.rows[0];
}

async function branchEventCount(branchId: string, event: string): Promise<number> {
  const rows = await db.query<{ total: number }>(
    'select count(*)::int as total from identity_audit_log where target_branch_id = $1 and event = $2',
    [branchId, event],
  );
  return rows.rows[0]?.total ?? 0;
}

describe('two managers editing the same branch (S37, S19)', () => {
  it('never deadlocks whichever of the two starts first', async () => {
    const owner = await ownerCookie();
    await createAdmin(owner);
    const admin = await loginAs('bea', ADMIN_PASSWORD);

    for (let round = 0; round < ROUNDS; round += 1) {
      const branchId = await createBranch(owner, `Norte ${round}`);
      const ownerName = `Norte A ${round}`;
      const adminName = `Norte B ${round}`;

      let ownerEdit: HttpResponse;
      let adminEdit: HttpResponse;
      if (round % 2 === 0) {
        [ownerEdit, adminEdit] = await startBoth(
          () => editBranch(owner, branchId, ownerName),
          () => editBranch(admin, branchId, adminName),
        );
      } else {
        [adminEdit, ownerEdit] = await startBoth(
          () => editBranch(admin, branchId, adminName),
          () => editBranch(owner, branchId, ownerName),
        );
      }

      expect([ownerEdit.status, adminEdit.status]).toEqual([200, 200]);
      expect([ownerName, adminName]).toContain((await branchState(branchId))?.name);
      // Both edits committed their own audit row, in the same transaction.
      expect(await branchEventCount(branchId, 'branch_updated')).toBe(2);
    }
  });
});

describe('an edit and a deactivation of the same branch (S37)', () => {
  it('never deadlocks whichever of the two starts first', async () => {
    const owner = await ownerCookie();

    for (let round = 0; round < ROUNDS; round += 1) {
      const branchId = await createBranch(owner, `Sur ${round}`);
      const name = `Sur Editada ${round}`;

      let edit: HttpResponse;
      let off: HttpResponse;
      if (round % 2 === 0) {
        [edit, off] = await startBoth(
          () => editBranch(owner, branchId, name),
          () => setBranchActive(owner, branchId, 'deactivate'),
        );
      } else {
        [off, edit] = await startBoth(
          () => setBranchActive(owner, branchId, 'deactivate'),
          () => editBranch(owner, branchId, name),
        );
      }

      expect([edit.status, off.status]).toEqual([200, 200]);
      const state = await branchState(branchId);
      expect(state).toEqual({ name, is_active: false });
      expect(await branchEventCount(branchId, 'branch_updated')).toBe(1);
      expect(await branchEventCount(branchId, 'branch_deactivated')).toBe(1);
    }
  });
});

describe('a manager editing a branch while the owner deactivates the manager (S19, S37)', () => {
  it('never deadlocks and leaves no branch change without its audit row', async () => {
    const owner = await ownerCookie();
    const { userId, username } = await createAdmin(owner);

    for (let round = 0; round < ROUNDS; round += 1) {
      const admin = await loginAs(username, ADMIN_PASSWORD);
      const branchId = await createBranch(owner, `Este ${round}`);
      const name = `Este Editada ${round}`;

      const edit = (): Promise<HttpResponse> => editBranch(admin, branchId, name);
      const deactivateManager = (): Promise<HttpResponse> =>
        request('POST', identityUserPath(userId, 'deactivate'), { cookie: owner });

      let editResponse: HttpResponse;
      let off: HttpResponse;
      if (round % 2 === 0) {
        [editResponse, off] = await startBoth(edit, deactivateManager);
      } else {
        [off, editResponse] = await startBoth(deactivateManager, edit);
      }

      // The deactivation always succeeds; the edit is either allowed while the
      // manager is still active or answered as an ended session, never a 500.
      expect(off.status).toBe(200);
      expect([200, 401]).toContain(editResponse.status);
      expect(await branchEventCount(branchId, 'branch_updated')).toBe(
        editResponse.status === 200 ? 1 : 0,
      );

      const reactivated = await request('POST', identityUserPath(userId, 'reactivate'), {
        cookie: owner,
      });
      expect(reactivated.status).toBe(200);
    }
  });
});

/** Sleeps 1 s on one branch event, so a second writer is deterministic. */
async function holdAuditInsert(event: 'branch_updated' | 'branch_deactivated'): Promise<void> {
  await db.query(
    `create function "${db.schema}".hold_branch_audit() returns trigger language plpgsql
       as $$ begin
         if new.event = '${event}' then perform pg_sleep(1); end if;
         return new;
       end $$`,
  );
  await db.query(
    `create trigger hold_branch_audit before insert on "${db.schema}".identity_audit_log
       for each row execute function "${db.schema}".hold_branch_audit()`,
  );
}

/** Waits until this run's branch write is inside the sleeping audit insert. */
async function auditIsHeld(): Promise<void> {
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
          and c.relname = 'identity_audit_log'`,
      [db.schema],
    );
    if ((held.rowCount ?? 0) > 0) {
      return;
    }
    await sleep(10);
  }
  throw new Error('la primera escritura nunca llegó a su registro de auditoría');
}

describe('fixed interleavings on the branch row (S37, decision 0007)', () => {
  it('lets a deactivation wait for an edit that already holds the branch row', async () => {
    const owner = await ownerCookie();
    const branchId = await createBranch(owner, 'Intercalado A');
    await holdAuditInsert('branch_updated');

    const edit = editBranch(owner, branchId, 'Intercalado A editada');
    await auditIsHeld();
    const off = setBranchActive(owner, branchId, 'deactivate');
    const [editResponse, offResponse] = await Promise.all([edit, off]);

    expect([editResponse.status, offResponse.status]).toEqual([200, 200]);
    expect(await branchState(branchId)).toEqual({
      name: 'Intercalado A editada',
      is_active: false,
    });
    const events = await db.query<{ event: string }>(
      `select event from identity_audit_log
        where target_branch_id = $1 order by occurred_at, id`,
      [branchId],
    );
    expect(events.rows.map((row) => row.event)).toEqual([
      'branch_created',
      'branch_updated',
      'branch_deactivated',
    ]);
  });

  it('lets an edit wait for a deactivation that already holds the branch row', async () => {
    const owner = await ownerCookie();
    const branchId = await createBranch(owner, 'Intercalado B');
    await holdAuditInsert('branch_deactivated');

    const off = setBranchActive(owner, branchId, 'deactivate');
    await auditIsHeld();
    const edit = editBranch(owner, branchId, 'Intercalado B editada');
    const [offResponse, editResponse] = await Promise.all([off, edit]);

    expect([offResponse.status, editResponse.status]).toEqual([200, 200]);
    // Editing a deactivated branch is allowed; deactivating it again is not asked.
    expect(await branchState(branchId)).toEqual({
      name: 'Intercalado B editada',
      is_active: false,
    });
    const events = await db.query<{ event: string }>(
      `select event from identity_audit_log
        where target_branch_id = $1 order by occurred_at, id`,
      [branchId],
    );
    expect(events.rows.map((row) => row.event)).toEqual([
      'branch_created',
      'branch_deactivated',
      'branch_updated',
    ]);
  });
});
