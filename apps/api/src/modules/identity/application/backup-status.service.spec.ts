import { describe, expect, it } from 'vitest';
import type { BackupStatusFile } from '@mipyme-os/contracts';
import type { BackupStatusReader } from './ports/backup-status-reader.port';
import type { AuthenticatedSession } from './session.service';
import { BackupStatusService } from './backup-status.service';
import { ForbiddenError, UnauthenticatedError } from '../domain/identity-errors';
import type { User } from '../domain/user';
import {
  FakeClock,
  FakeIdentityStore,
  FakeUnitOfWork,
  FakeUserRepository,
} from '../testing/identity-fakes.test-support';

/**
 * The backup status use case (S51) at the level of its rules: the same capability
 * check as the rest of the API, the same answer for a file that is not there, and
 * the fact that reading it changes nothing.
 *
 * The state derivation itself is proven in `domain/backup-status.spec.ts`; here
 * the point is who may ask, what the actor is checked against, and that a missing
 * or broken file is still a successful read.
 */
const NOW = new Date('2026-12-03T12:00:00.000Z');
const BUSINESS = 'business-1';
const SHA256 = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08';

class FakeBackupStatusReader implements BackupStatusReader {
  reads = 0;
  text: string | undefined;

  readText(): Promise<string | undefined> {
    this.reads += 1;
    return Promise.resolve(this.text);
  }
}

function statusText(overrides: Partial<BackupStatusFile> = {}): string {
  const file: BackupStatusFile = {
    schemaVersion: 1,
    intervalHours: 24,
    lastAttempt: { at: '2026-12-03T03:00:00.000Z', result: 'ok' },
    lastSuccess: {
      at: '2026-12-02T03:00:00.000Z',
      fileName: 'mipyme-20261202T030000Z.dump',
      sizeBytes: 1_048_576,
      sha256: SHA256,
      rowCounts: { business: 1 },
    },
    failureCode: null,
    ...overrides,
  };
  return JSON.stringify(file);
}

function pushUser(store: FakeIdentityStore, overrides: Partial<User> = {}): User {
  const user: User = {
    id: 'user-owner',
    businessId: BUSINESS,
    fullName: 'Ana Pérez',
    username: 'ana',
    passwordHash: 'argon2id$hash',
    role: 'owner',
    isActive: true,
    ...overrides,
  };
  store.users.push(user);
  return user;
}

function identity(overrides: Partial<AuthenticatedSession> = {}): AuthenticatedSession {
  return {
    sessionId: 'session-1',
    userId: 'user-owner',
    businessId: BUSINESS,
    role: 'owner',
    ...overrides,
  };
}

function harness(): {
  service: BackupStatusService;
  store: FakeIdentityStore;
  reader: FakeBackupStatusReader;
  unitOfWork: FakeUnitOfWork;
} {
  const store = new FakeIdentityStore();
  const reader = new FakeBackupStatusReader();
  const unitOfWork = new FakeUnitOfWork(store);
  const clock = new FakeClock(NOW);
  const users = new FakeUserRepository(store);
  pushUser(store);
  return {
    service: new BackupStatusService({ unitOfWork, users, reader, clock }),
    store,
    reader,
    unitOfWork,
  };
}

describe('BackupStatusService access (S12, S51)', () => {
  it('answers the status to the owner and to the admin', async () => {
    const { service, reader, store } = harness();
    reader.text = statusText();

    const owner = await service.read(identity());
    expect(owner.state).toBe('ok');
    expect(owner.lastSuccessAt).toBe('2026-12-02T03:00:00.000Z');

    pushUser(store, {
      id: 'user-admin',
      fullName: 'Bea Admin',
      username: 'bea',
      role: 'admin',
    });
    const admin = await service.read(identity({ userId: 'user-admin', role: 'admin' }));
    expect(admin).toEqual(owner);
  });

  it('refuses every other role with the forbidden error and reads nothing', async () => {
    for (const role of ['cashier', 'warehouse'] as const) {
      const { service, reader, store } = harness();
      reader.text = statusText();
      pushUser(store, {
        id: 'user-other',
        fullName: 'Carla Caja',
        username: 'carla',
        role,
      });

      await expect(service.read(identity({ userId: 'user-other', role }))).rejects.toBeInstanceOf(
        ForbiddenError,
      );
      // The file is not even opened for a role that may not see it.
      expect(reader.reads).toBe(0);
    }
  });

  it('refuses an actor that is inactive, gone or from another business', async () => {
    const { service, reader, store } = harness();
    reader.text = statusText();

    pushUser(store, {
      id: 'user-inactive',
      fullName: 'Carla Caja',
      username: 'carla',
      role: 'admin',
      isActive: false,
    });
    await expect(
      service.read(identity({ userId: 'user-inactive', role: 'admin' })),
    ).rejects.toBeInstanceOf(UnauthenticatedError);

    await expect(
      service.read(identity({ userId: 'user-ghost', role: 'owner' })),
    ).rejects.toBeInstanceOf(UnauthenticatedError);

    // The row exists, but not in the business the session claims.
    await expect(service.read(identity({ businessId: 'business-2' }))).rejects.toBeInstanceOf(
      UnauthenticatedError,
    );

    expect(reader.reads).toBe(0);
  });
});

describe('BackupStatusService answer (S51)', () => {
  it('answers unknown, never an error, when there is no readable status file', async () => {
    const { service, reader } = harness();
    reader.text = undefined;

    await expect(service.read(identity())).resolves.toEqual({
      state: 'unknown',
      lastAttemptAt: null,
      lastSuccessAt: null,
      sizeBytes: null,
      failureCode: null,
    });
    expect(reader.reads).toBe(1);
  });

  it('answers unknown for a file the strict reader rejects', async () => {
    const { service, reader } = harness();
    reader.text = '{"schemaVersion":1}';

    expect((await service.read(identity())).state).toBe('unknown');
  });

  it('answers unknown for an instant from the future past the shared tolerance (S45, S51)', async () => {
    const { service, reader } = harness();
    const fromTheFuture = new Date(NOW.getTime() + 11 * 60_000).toISOString();
    reader.text = statusText({
      lastSuccess: {
        at: fromTheFuture,
        fileName: 'mipyme-20261203T121100Z.dump',
        sizeBytes: 2_048,
        sha256: SHA256,
        rowCounts: { business: 1 },
      },
    });

    // Never a guess and never an error: the panel reports it as unknown.
    await expect(service.read(identity())).resolves.toEqual({
      state: 'unknown',
      lastAttemptAt: null,
      lastSuccessAt: null,
      sizeBytes: null,
      failureCode: null,
    });
  });

  it('decides the tolerance with the injected clock, ten minutes either way', async () => {
    const inside = harness();
    inside.reader.text = statusText({
      lastAttempt: { at: new Date(NOW.getTime() + 600_000).toISOString(), result: 'ok' },
    });
    expect((await inside.service.read(identity())).state).toBe('ok');

    const past = harness();
    past.reader.text = statusText({
      lastAttempt: { at: new Date(NOW.getTime() + 600_001).toISOString(), result: 'ok' },
    });
    expect((await past.service.read(identity())).state).toBe('unknown');
  });

  it('answers unknown for an interval past the bound the writer can produce', async () => {
    const { service, reader } = harness();
    reader.text = statusText({ intervalHours: 8785 });

    expect((await service.read(identity())).state).toBe('unknown');
  });

  it('derives stale from the clock, not from the file alone', async () => {
    const { service, reader } = harness();
    // Three days old with a daily interval: two missed runs (S51).
    reader.text = statusText({
      lastSuccess: {
        at: '2026-11-30T12:00:00.000Z',
        fileName: 'mipyme-20261130T120000Z.dump',
        sizeBytes: 2_048,
        sha256: SHA256,
        rowCounts: {},
      },
    });

    const response = await service.read(identity());
    expect(response.state).toBe('stale');
    expect(response.lastSuccessAt).toBe('2026-11-30T12:00:00.000Z');
    expect(response.sizeBytes).toBe(2_048);
  });

  it('reads and changes nothing: no audit row, no user or session write', async () => {
    const { service, reader, store, unitOfWork } = harness();
    reader.text = statusText();
    const before = {
      users: JSON.stringify(store.users),
      sessions: JSON.stringify(store.sessions),
      audit: store.audit.length,
    };

    await service.read(identity());

    expect(JSON.stringify(store.users)).toBe(before.users);
    expect(JSON.stringify(store.sessions)).toBe(before.sessions);
    expect(store.audit.length).toBe(before.audit);
    expect(unitOfWork.commits).toBe(unitOfWork.runs);
  });
});
