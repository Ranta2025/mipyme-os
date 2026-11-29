/**
 * A server-side session (S4).
 *
 * The row never holds the token the browser carries: `tokenHash` is the SHA-256
 * of it (S6). Expiry is not a column but a rule of the policy, evaluated against
 * the current time, so changing the configured limits applies to every session
 * and nothing has to be rewritten on each request.
 */
export interface Session {
  readonly id: string;
  readonly businessId: string;
  readonly userId: string;
  readonly tokenHash: string;
  readonly createdAt: Date;
  readonly lastUsedAt: Date;
  readonly revokedAt: Date | null;
}

export interface SessionExpiryPolicy {
  /** Longest life of a session, activity or not. */
  readonly absoluteTtlMs: number;
  /** How long a session survives without a request. */
  readonly idleTtlMs: number;
}

/** True when the absolute or the idle limit has been reached (S4). */
export function isSessionExpired(
  session: Session,
  policy: SessionExpiryPolicy,
  now: Date,
): boolean {
  const time = now.getTime();
  if (time >= session.createdAt.getTime() + policy.absoluteTtlMs) {
    return true;
  }
  return time >= session.lastUsedAt.getTime() + policy.idleTtlMs;
}
