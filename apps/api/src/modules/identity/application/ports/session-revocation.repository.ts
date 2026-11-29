/**
 * Driven port: revoking every session of one user (S13).
 *
 * Deactivation, a role change and a password reset take effect immediately, so
 * they revoke the sessions of that user in the same unit as the change. Changing
 * the own password keeps the session that made the request and revokes the rest.
 * The sessions are revoked, never deleted: the row and the audit trail stay
 * coherent and a replay of an old cookie finds a revoked session (S4).
 */
export const SESSION_REVOCATION_REPOSITORY = Symbol('SessionRevocationRepository');

export interface RevokeUserSessionsInput {
  readonly userId: string;
  readonly at: Date;
  /** The session that must keep working (own password change, S13). */
  readonly exceptSessionId?: string;
}

export interface SessionRevocationRepository {
  revokeAllForUser(input: RevokeUserSessionsInput): Promise<void>;
}
