import type { AuditEvent } from '../../domain/audit';
import type { AuditCursor } from '../../domain/audit-cursor';
import type { AuditLogEntry } from '@mipyme-os/contracts';

/**
 * Driven port: the read side of the audit trail (S40).
 *
 * The append side is `AuditRepository` (insert only). This port only selects:
 * the trail is append-only, so there is no update and no delete to expose, and
 * reading it is not recorded either.
 *
 * The page is a keyset over the index `(business_id, occurred_at, id)`, newest
 * first: `cursor` is the last row of the previous page and the query asks for the
 * rows strictly behind it. Rows with no business (a failed login for a username
 * that does not exist) belong to no business and never appear here.
 *
 * The adapter resolves the display names in the same statement: actor and target
 * as name and username, the branch of a branch event, and the roles of a role
 * change. Nothing in this shape can carry a password, a hash or a token (S6).
 */
export const AUDIT_QUERY_REPOSITORY = Symbol('AuditQueryRepository');

export interface AuditListFilter {
  readonly businessId: string;
  /** Inclusive lower and upper bound of `occurredAt`, when asked for. */
  readonly from?: Date;
  readonly to?: Date;
  /**
   * Event types to include. The use case resolves the default: every known event
   * except the hidden ones (S41), or exactly what the request asked for.
   */
  readonly events: readonly AuditEvent[];
  /** A user who is either the actor or the target of the row (S40). */
  readonly userId?: string;
  readonly cursor?: AuditCursor;
  readonly limit: number;
}

export interface AuditListPage {
  readonly entries: readonly AuditLogEntry[];
  /** The last row of this page when there is at least one more row behind it. */
  readonly nextCursor: AuditCursor | null;
}

export interface AuditQueryRepository {
  list(filter: AuditListFilter): Promise<AuditListPage>;
}
