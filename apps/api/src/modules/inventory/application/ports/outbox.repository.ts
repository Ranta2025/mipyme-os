import type { InventoryDocumentPostedPayload, OutboxEventType } from '@mipyme-os/contracts';

/**
 * Driven port: the shared outbox (S22).
 *
 * One row per business event, written **in the same unit of work** as the change it
 * announces: if the posting rolls back, the event disappears with it, so a dispatcher
 * can never see half a posting. The port has only `append`; a dispatcher updates
 * `published_at` through its own port, and the trigger of migration 0009 refuses any
 * other change.
 */
export const OUTBOX_REPOSITORY = Symbol('OutboxRepository');

export interface NewOutboxEvent {
  readonly businessId: string;
  readonly type: OutboxEventType;
  readonly payload: InventoryDocumentPostedPayload | Readonly<Record<string, unknown>>;
  readonly occurredAt: Date;
}

export interface OutboxRepository {
  append(event: NewOutboxEvent): Promise<void>;
}
