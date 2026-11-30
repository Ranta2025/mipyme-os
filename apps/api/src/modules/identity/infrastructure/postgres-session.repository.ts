import { eq, and, isNull, ne } from 'drizzle-orm';
import type { Session } from '../domain/session';
import type {
  NewSession,
  RevokeUserSessionsInput,
  SessionRepository,
} from '../application/ports/session.repository';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { identitySession as sessionTable } from './identity.schema';

/**
 * Drizzle adapter of `SessionRepository` (S4, S9).
 *
 * The idle limit moves forward with `touchLastUsed` on every accepted request;
 * `revoke` marks the row instead of deleting it, so the audit trail and the
 * session agree and a replay of the old cookie finds a revoked session.
 * `findById` is the re-read the unit that stores a hash does before writing: the
 * session of the request can end while the password hashes (S13, S23).
 */
const columns = {
  id: sessionTable.id,
  businessId: sessionTable.businessId,
  userId: sessionTable.userId,
  tokenHash: sessionTable.tokenHash,
  createdAt: sessionTable.createdAt,
  lastUsedAt: sessionTable.lastUsedAt,
  revokedAt: sessionTable.revokedAt,
};

interface SessionRow {
  readonly id: string;
  readonly businessId: string;
  readonly userId: string;
  readonly tokenHash: string;
  readonly createdAt: Date;
  readonly lastUsedAt: Date;
  readonly revokedAt: Date | null;
}

function toSession(row: SessionRow): Session {
  return {
    id: row.id,
    businessId: row.businessId,
    userId: row.userId,
    tokenHash: row.tokenHash,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    revokedAt: row.revokedAt,
  };
}

export class PostgresSessionRepository implements SessionRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async create(input: NewSession): Promise<Session> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .insert(sessionTable)
      .values({
        businessId: input.businessId,
        userId: input.userId,
        tokenHash: input.tokenHash,
        createdAt: input.createdAt,
        lastUsedAt: input.lastUsedAt,
      })
      .returning(columns);
    const row = rows[0];
    if (row === undefined) {
      throw new Error('La inserción de la sesión no devolvió ninguna fila.');
    }
    return toSession(row);
  }

  async findByTokenHash(tokenHash: string): Promise<Session | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(sessionTable)
      .where(eq(sessionTable.tokenHash, tokenHash))
      .limit(1);
    const row = rows[0];
    return row === undefined ? undefined : toSession(row);
  }

  async findById(sessionId: string): Promise<Session | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(sessionTable)
      .where(eq(sessionTable.id, sessionId))
      .limit(1);
    const row = rows[0];
    return row === undefined ? undefined : toSession(row);
  }

  async touchLastUsed(sessionId: string, at: Date): Promise<void> {
    await this.unitOfWork
      .currentTransaction()
      .update(sessionTable)
      .set({ lastUsedAt: at })
      .where(eq(sessionTable.id, sessionId));
  }

  async revoke(sessionId: string, at: Date): Promise<void> {
    await this.unitOfWork
      .currentTransaction()
      .update(sessionTable)
      .set({ revokedAt: at })
      .where(eq(sessionTable.id, sessionId));
  }

  async revokeAllForUser(input: RevokeUserSessionsInput): Promise<void> {
    const conditions = [eq(sessionTable.userId, input.userId), isNull(sessionTable.revokedAt)];
    if (input.exceptSessionId !== undefined) {
      conditions.push(ne(sessionTable.id, input.exceptSessionId));
    }
    await this.unitOfWork
      .currentTransaction()
      .update(sessionTable)
      .set({ revokedAt: input.at })
      .where(and(...conditions));
  }
}
