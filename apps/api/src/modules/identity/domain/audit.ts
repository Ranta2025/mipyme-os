import type { UserRole } from '@mipyme-os/contracts';

/**
 * Audit trail of the identity block (S7, S16).
 *
 * Rows are appended in the same transaction as the change they describe and the
 * database refuses to update or delete them, so the trail cannot be rewritten.
 * `businessId` is null only for a failed login whose username does not exist:
 * there is no business to attribute it to, and dropping the row would hide an
 * attempt against the install.
 *
 * `username` and `address` are what the per-username and per-address throttle
 * counts, so the throttle and the audit trail are one source of truth and no
 * extra state has to be written or pruned. User-management events name the user
 * they are about in `targetUserId` (S16), and a role change also carries the role
 * before and after it; every other event leaves both of those null, which is what
 * the database check enforces.
 *
 * `attempt_throttled` is the one row a refused attempt leaves (S24): the login and
 * the own-password paths store it before they answer 429, one row per attempt, and
 * it names the attempt with the same `username` and `address` the limit counts. It
 * is not a failure: the throttle never counts it, and reusing `login_failed` would
 * make every throttled request extend the limit it just hit.
 */
export type AuditEvent =
  | 'setup'
  | 'login_succeeded'
  | 'login_failed'
  | 'logout'
  | 'user_created'
  | 'user_name_changed'
  | 'user_role_changed'
  | 'user_deactivated'
  | 'user_reactivated'
  | 'user_password_reset'
  | 'own_password_changed'
  | 'password_change_failed'
  | 'attempt_throttled';

export interface AuditEntry {
  readonly businessId: string | null;
  readonly event: AuditEvent;
  readonly actorUserId: string | null;
  /** Normalized username the attempt was made with, never the password (S6). */
  readonly username: string | null;
  /** Address the request came from, used for the per-address throttle. */
  readonly address: string | null;
  readonly occurredAt: Date;
  /** User a management event is about (S16); null for the auth events. */
  readonly targetUserId?: string | null;
  /** Role before and after a role change; both null for every other event. */
  readonly oldRole?: UserRole | null;
  readonly newRole?: UserRole | null;
}
