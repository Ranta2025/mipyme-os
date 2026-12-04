import type { CatalogAuditEvent, CatalogAuditTargetKind } from '@mipyme-os/contracts';
import type { AuditValues } from '../../domain/catalog-types';

/**
 * Driven port: the append-only catalog trail (S12).
 *
 * There is no `update` and no `delete` on purpose: the interface of this port is
 * the rule, the migration refuses both statements (and TRUNCATE) with a trigger,
 * and the application role holds only `SELECT` and `INSERT` on the table. A row is
 * appended in the same unit of work as the change it describes, so a rollback
 * takes the record with it.
 *
 * `oldValues` is `null` only for an event that creates the target, and
 * `newValues` carries the state the change leaves behind. Quantity and factor
 * values stay the exact decimal **string** the column holds, never a `number`.
 */
export const CATALOG_AUDIT_REPOSITORY = Symbol('CatalogAuditRepository');

export interface NewCatalogAuditEntry {
  readonly businessId: string;
  readonly event: CatalogAuditEvent;
  readonly actorUserId: string;
  readonly targetKind: CatalogAuditTargetKind;
  readonly targetId: string;
  readonly oldValues: AuditValues | null;
  readonly newValues: AuditValues | null;
  readonly occurredAt: Date;
}

export interface CatalogAuditRepository {
  append(entry: NewCatalogAuditEntry): Promise<void>;
}
