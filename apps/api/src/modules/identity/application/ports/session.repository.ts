import type { Session } from '../../domain/session';

/**
 * Driven port: server-side sessions (S4, S9, S13).
 *
 * Lookup is by token hash, which is the only thing the database stores. There is
 * no "list all sessions" and no "delete": a session is revoked, never removed, so
 * the audit trail and the row stay coherent.
 *
 * Deactivation, a role change and a password reset take effect immediately, so
 * they revoke every session of that user in the same unit as the change; changing
 * the own password keeps the session that made the request and revokes the rest.
 * `findById` is what the unit that is about to write re-reads: since S23 a
 * password is verified and hashed with no unit open, and the session of the
 * request can end in that window (S13, S23).
 */
export const SESSION_REPOSITORY = Symbol('SessionRepository');

export interface NewSession {
  readonly businessId: string;
  readonly userId: string;
  readonly tokenHash: string;
  readonly createdAt: Date;
  readonly lastUsedAt: Date;
}

export interface RevokeUserSessionsInput {
  readonly userId: string;
  readonly at: Date;
  /** The session that must keep working (own password change, S13). */
  readonly exceptSessionId?: string;
}

export interface SessionRepository {
  create(input: NewSession): Promise<Session>;
  findByTokenHash(tokenHash: string): Promise<Session | undefined>;
  /**
   * The session of this id, read again inside the current unit: the row the guard
   * resolved, to refuse a request whose session ended while it hashed (S13, S23).
   */
  findById(sessionId: string): Promise<Session | undefined>;
  touchLastUsed(sessionId: string, at: Date): Promise<void>;
  revoke(sessionId: string, at: Date): Promise<void>;
  /** Revokes every live session of one user, keeping the excepted one (S13). */
  revokeAllForUser(input: RevokeUserSessionsInput): Promise<void>;
}
