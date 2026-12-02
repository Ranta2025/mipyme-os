import type { UserRole } from './identity.js';

/**
 * Audit trail contracts (S40, S41).
 *
 * The trail is append-only: this module only has the shapes the screen reads.
 * There is no request that changes or deletes a record, and reading the trail is
 * not recorded either (S40).
 *
 * A row carries who did what, when and about whom or which branch, and never a
 * password, a hash or a session token (S6): the shapes below have no field able
 * to carry one, and the API builds them from the columns the audit table has.
 */

/**
 * Every event the trail can store, in the order the migration's check constraint
 * lists them. The last four are the branch events of S38; `attempt_throttled` is
 * the row a refused login leaves (S24).
 */
export const IDENTITY_AUDIT_EVENTS = [
  'setup',
  'login_succeeded',
  'login_failed',
  'logout',
  'user_created',
  'user_name_changed',
  'user_role_changed',
  'user_deactivated',
  'user_reactivated',
  'user_password_reset',
  'own_password_changed',
  'password_change_failed',
  'attempt_throttled',
  'branch_created',
  'branch_updated',
  'branch_deactivated',
  'branch_reactivated',
] as const;

/** One event name of the closed set above. */
export type AuditEvent = (typeof IDENTITY_AUDIT_EVENTS)[number];

/**
 * Rows per page of `GET /api/v1/audit`: 50 unless the request asks for another
 * size, and never more than 200 (S40). Both are part of the contract so the
 * screen and the API cap the page the same way.
 */
export const AUDIT_PAGE_DEFAULT_LIMIT = 50;
export const AUDIT_PAGE_MAX_LIMIT = 200;

/**
 * The one event the list leaves out unless the request asks for it: a burst of
 * failures can write thousands of `attempt_throttled` rows, and the trail is read
 * newest first, so they would hide everything else (S41). Asking for the event
 * type shows it.
 */
export const AUDIT_EVENTS_HIDDEN_BY_DEFAULT: readonly AuditEvent[] = ['attempt_throttled'];

/** A user named by a row, as the trail stores it: the display name and the login name. */
export interface AuditUserRef {
  readonly name: string;
  readonly username: string;
}

/** The branch a branch event is about (S38). */
export interface AuditBranchRef {
  readonly id: string;
  readonly name: string;
}

/**
 * One row of the trail (S40); `AuditEntry` is the API's write shape, this is what
 * the list returns, so the two names cannot be confused in the mapper.
 *
 * `actor` is who did it; `targetUser` the user a user-management event is about;
 * `branch` the branch a branch event is about; `oldRole` and `newRole` only a role
 * change; `attemptedUsername` and `address` the login or password attempt, which
 * is how a failed sign-in against a username that does not exist is read. Every
 * field that does not apply to an event is `null`, never absent.
 *
 * A row with no business (a failed login for an unknown username) belongs to no
 * business and is not listed.
 */
export interface AuditLogEntry {
  readonly event: AuditEvent;
  /** Instant of the event, ISO 8601 with timezone; the screen shows it in local time. */
  readonly occurredAt: string;
  readonly actor: AuditUserRef | null;
  readonly targetUser: AuditUserRef | null;
  readonly oldRole: UserRole | null;
  readonly newRole: UserRole | null;
  readonly branch: AuditBranchRef | null;
  readonly attemptedUsername: string | null;
  readonly address: string | null;
}

/**
 * Body of `GET /api/v1/audit`, newest first.
 *
 * `nextCursor` is opaque: the screen sends it back unchanged to load the next
 * page and never builds or reads one. `null` means there is nothing more.
 */
export interface AuditListResponse {
  readonly entries: readonly AuditLogEntry[];
  readonly nextCursor: string | null;
}

/**
 * Query of `GET /api/v1/audit` (S40): an optional date range, one or more event
 * types, a user (as actor or as target), the page size and the opaque cursor.
 *
 * `from` and `to` are ISO 8601 instants and both bounds are inclusive. Without
 * `events`, the list hides `AUDIT_EVENTS_HIDDEN_BY_DEFAULT`; asking for that event
 * type explicitly is what shows it.
 */
export interface AuditListQuery {
  readonly from?: string;
  readonly to?: string;
  readonly events?: readonly AuditEvent[];
  readonly userId?: string;
  readonly cursor?: string;
  readonly limit?: number;
}
