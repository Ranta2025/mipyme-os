import type { NewOutboxEvent, OutboxRepository } from '../application/ports/outbox.repository';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { outboxEvent } from '../../../platform/outbox/outbox.schema';
import type {
  InventoryAuditRepository,
  NewInventoryAuditEntry,
} from '../application/ports/inventory-audit.repository';
import { inventoryAuditLog } from './inventory.schema';

/**
 * Drizzle adapters of the two append-only trails of the posting (S22).
 *
 * The shared outbox lives in the platform (`platform/outbox/outbox.schema.ts`) because
 * every module publishes there; the inventory audit log is the block's own. Both are
 * written in the same unit of work as the change they describe, so a rollback takes the
 * record with it, and both refuse `UPDATE`, `DELETE` and `TRUNCATE` with the triggers of
 * migration 0009.
 *
 * The inventory audit adapter lives here with the outbox one because they are the two
 * "write a row nobody edits" adapters of the block; neither has a read path in I1.
 */
export class PostgresOutboxRepository implements OutboxRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async append(event: NewOutboxEvent): Promise<void> {
    await this.unitOfWork
      .currentTransaction()
      .insert(outboxEvent)
      .values({
        businessId: event.businessId,
        type: event.type,
        payload: { ...event.payload },
        occurredAt: event.occurredAt,
      });
  }
}

export class PostgresInventoryAuditRepository implements InventoryAuditRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async append(entry: NewInventoryAuditEntry): Promise<void> {
    await this.unitOfWork
      .currentTransaction()
      .insert(inventoryAuditLog)
      .values({
        businessId: entry.businessId,
        event: entry.event,
        actorUserId: entry.actorUserId,
        targetKind: entry.targetKind,
        targetId: entry.targetId,
        oldValues: entry.oldValues === null ? null : { ...entry.oldValues },
        newValues: entry.newValues === null ? null : { ...entry.newValues },
        occurredAt: entry.occurredAt,
      });
  }
}
