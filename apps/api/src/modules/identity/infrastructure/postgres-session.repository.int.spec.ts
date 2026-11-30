import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  startIntegrationDatabase,
  type IntegrationDatabase,
} from '../../../platform/testing/integration-database.test-support';
import { PostgresSessionRepository } from './postgres-session.repository';

/**
 * S13, S33: revoking every session of one user, with and without the session that
 * must keep working.
 *
 * A password reset, a deactivation and a role change revoke them all; the own
 * password change keeps the session that made the request. The rule lives in the
 * SQL of this adapter, so a fake cannot prove it: the run is against a real
 * PostgreSQL, in the throwaway schema of the integration harness, and the rows are
 * read back instead of trusting the method's return value (which it does not
 * have).
 */
const FIRST_REVOCATION = new Date('2026-01-02T03:04:05.000Z');
const SECOND_REVOCATION = new Date('2026-01-03T03:04:05.000Z');

let db: IntegrationDatabase;
let repository: PostgresSessionRepository;
let businessId: string;
let userId: string;
let otherUserId: string;

beforeEach(async () => {
  db = await startIntegrationDatabase();
  await db.migrate();
  repository = new PostgresSessionRepository(db.unitOfWork);

  businessId = randomUUID();
  userId = randomUUID();
  otherUserId = randomUUID();
  await db.query('insert into business (id, name) values ($1, $2)', [
    businessId,
    'Bodega La Esquina',
  ]);
  for (const [id, username] of [
    [userId, 'ana'],
    [otherUserId, 'carla'],
  ] as const) {
    await db.query(
      `insert into identity_user (id, business_id, full_name, username, password_hash, role)
       values ($1, $2, $3, $4, $5, $6)`,
      [
        id,
        businessId,
        username,
        username,
        `argon2id$${username}`,
        username === 'ana' ? 'owner' : 'cashier',
      ],
    );
  }
});

afterEach(async () => {
  await db.close();
});

/** Creates a session for the user in its own unit, as the login does. */
async function session(owner: string, token: string): Promise<string> {
  const created = await db.unitOfWork.run(
    async () =>
      await repository.create({
        businessId,
        userId: owner,
        tokenHash: token,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        lastUsedAt: new Date('2026-01-01T00:00:00.000Z'),
      }),
  );
  return created.id;
}

async function revokedAt(): Promise<Map<string, Date | null>> {
  const { rows } = await db.query<{ id: string; revoked_at: Date | null }>(
    'select id, revoked_at from identity_session',
  );
  return new Map(rows.map((row) => [row.id, row.revoked_at]));
}

describe('PostgresSessionRepository.revokeAllForUser (S13, S33)', () => {
  it('keeps the session it is told to except and revokes the rest of that user', async () => {
    const first = await session(userId, 'hash-1');
    const second = await session(userId, 'hash-2');
    const kept = await session(userId, 'hash-3');
    const foreign = await session(otherUserId, 'hash-4');

    await db.unitOfWork.run(async () =>
      repository.revokeAllForUser({ userId, at: FIRST_REVOCATION, exceptSessionId: kept }),
    );

    const revoked = await revokedAt();
    expect(revoked.get(first)).toEqual(FIRST_REVOCATION);
    expect(revoked.get(second)).toEqual(FIRST_REVOCATION);
    // The own password change keeps its own session alive (S13).
    expect(revoked.get(kept)).toBeNull();
    // Another user's session is not touched.
    expect(revoked.get(foreign)).toBeNull();
  });

  it('revokes every session of the user when nothing is excepted', async () => {
    const first = await session(userId, 'hash-1');
    const second = await session(userId, 'hash-2');
    const kept = await session(userId, 'hash-3');
    const foreign = await session(otherUserId, 'hash-4');

    await db.unitOfWork.run(async () =>
      repository.revokeAllForUser({ userId, at: FIRST_REVOCATION }),
    );

    const revoked = await revokedAt();
    expect([first, second, kept].map((id) => revoked.get(id))).toEqual([
      FIRST_REVOCATION,
      FIRST_REVOCATION,
      FIRST_REVOCATION,
    ]);
    expect(revoked.get(foreign)).toBeNull();
  });

  it('revokes only the sessions that are still alive, so an earlier date stays', async () => {
    const first = await session(userId, 'hash-1');
    const kept = await session(userId, 'hash-2');
    await db.unitOfWork.run(async () =>
      repository.revokeAllForUser({ userId, at: FIRST_REVOCATION, exceptSessionId: kept }),
    );

    await db.unitOfWork.run(async () =>
      repository.revokeAllForUser({ userId, at: SECOND_REVOCATION }),
    );

    const revoked = await revokedAt();
    // The row of the first revocation keeps the moment it was revoked: the trail
    // says when each session ended, not when it was last looked at.
    expect(revoked.get(first)).toEqual(FIRST_REVOCATION);
    expect(revoked.get(kept)).toEqual(SECOND_REVOCATION);
  });
});
