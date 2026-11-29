import type { Session } from '../../domain/session';

/**
 * Driven port: server-side sessions (S4, S9).
 *
 * Lookup is by token hash, which is the only thing the database stores. There is
 * no "list all sessions" and no "delete": a session is revoked, never removed, so
 * the audit trail and the row stay coherent.
 */
export const SESSION_REPOSITORY = Symbol('SessionRepository');

export interface NewSession {
  readonly businessId: string;
  readonly userId: string;
  readonly tokenHash: string;
  readonly createdAt: Date;
  readonly lastUsedAt: Date;
}

export interface SessionRepository {
  create(input: NewSession): Promise<Session>;
  findByTokenHash(tokenHash: string): Promise<Session | undefined>;
  touchLastUsed(sessionId: string, at: Date): Promise<void>;
  revoke(sessionId: string, at: Date): Promise<void>;
}
