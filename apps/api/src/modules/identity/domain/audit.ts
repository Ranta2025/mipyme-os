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
 *
 * The four `branch_*` events are the branch trail of S38: creating, editing,
 * deactivating and reactivating a branch name the branch they are about in
 * `targetBranchId` and nothing else does, which is what the database check
 * `identity_audit_log_target_branch_check` enforces. The main branch created by
 * setup has no branch event of its own: the `setup` record covers it, so setup
 * does not write a second row for the branch it creates.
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
  | 'attempt_throttled'
  | 'branch_created'
  | 'branch_updated'
  | 'branch_deactivated'
  | 'branch_reactivated';

/**
 * The events whose `username` and `address` columns name an **attempt** (S3, S22):
 * the login or own-password input that produced the row, which is how a failed
 * sign-in against a username that does not exist is read (S40). Every other
 * event names its users in `actorUserId`/`targetUserId`, so the audit screen
 * shows `attemptedUsername` only for these and leaves it `null` elsewhere.
 */
export const AUDIT_ATTEMPT_EVENTS: readonly AuditEvent[] = [
  'login_succeeded',
  'login_failed',
  'own_password_changed',
  'password_change_failed',
  'attempt_throttled',
];

export interface AuditEntry {
  readonly businessId: string | null;
  readonly event: AuditEvent;
  readonly actorUserId: string | null;
  /** Normalized username the attempt was made with, never the password (S6). */
  readonly username: string | null;
  /** Address the request came from, used for the per-address throttle. */
  readonly address: string | null;
  readonly occurredAt: Date;
  /** User a management event is about (S16); null for the auth and branch events. */
  readonly targetUserId?: string | null;
  /** Branch a branch event is about (S38); null for every other event. */
  readonly targetBranchId?: string | null;
  /** Role before and after a role change; both null for every other event. */
  readonly oldRole?: UserRole | null;
  readonly newRole?: UserRole | null;
}
