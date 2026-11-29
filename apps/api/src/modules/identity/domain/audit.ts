/**
 * Audit trail of the identity block (S7).
 *
 * Rows are appended in the same transaction as the change they describe and the
 * database refuses to update or delete them, so the trail cannot be rewritten.
 * `businessId` is null only for a failed login whose username does not exist:
 * there is no business to attribute it to, and dropping the row would hide an
 * attempt against the install.
 *
 * `username` and `address` are what the per-username and per-address throttle
 * counts, so the throttle and the audit trail are one source of truth and no
 * extra state has to be written or pruned.
 */
export type AuditEvent = 'setup' | 'login_succeeded' | 'login_failed' | 'logout';

export interface AuditEntry {
  readonly businessId: string | null;
  readonly event: AuditEvent;
  readonly actorUserId: string | null;
  /** Normalized username the attempt was made with, never the password (S6). */
  readonly username: string | null;
  /** Address the request came from, used for the per-address throttle. */
  readonly address: string | null;
  readonly occurredAt: Date;
}
