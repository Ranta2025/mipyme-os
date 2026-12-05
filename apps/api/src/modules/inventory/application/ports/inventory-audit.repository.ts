import type { InventoryAuditEvent, InventoryAuditTargetKind } from '@mipyme-os/contracts';

/**
 * Driven port: the append-only inventory trail (S22).
 *
 * There is no `update` and no `delete` on purpose: the interface of this port is
 * the rule, the migration refuses both statements (and TRUNCATE) with a trigger,
 * and the application role holds only `SELECT` and `INSERT` on the table. A row is
 * appended in the same unit of work as the change it describes, so a rollback takes
 * the record with it.
 *
 * `oldValues` is `null` only for an event that creates the target, and `newValues`
 * carries the state the change leaves behind. A value stays the exact decimal
 * string the column holds, never a `number`.
 */
export const INVENTORY_AUDIT_REPOSITORY = Symbol('InventoryAuditRepository');

export type InventoryAuditValues = Readonly<Record<string, string | boolean | null>>;

export interface NewInventoryAuditEntry {
  readonly businessId: string;
  readonly event: InventoryAuditEvent;
  readonly actorUserId: string;
  readonly targetKind: InventoryAuditTargetKind;
  readonly targetId: string;
  readonly oldValues: InventoryAuditValues | null;
  readonly newValues: InventoryAuditValues | null;
  readonly occurredAt: Date;
}

export interface InventoryAuditRepository {
  append(entry: NewInventoryAuditEntry): Promise<void>;
}
