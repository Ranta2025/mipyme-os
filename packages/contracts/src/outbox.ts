/**
 * The shared outbox every module publishes to (S22 of the catalog specification).
 *
 * A business event is a row of `outbox_event` written **in the same transaction**
 * as the change it announces: if the change rolls back, the event disappears with
 * it, and a reader that dispatches the outbox later can never see half of a
 * posting. A row starts with `published_at` `null` and keeps the instant it was
 * published, so the table is also the delivery log.
 *
 * The closed set below is what the migration's check constraint enforces: an event
 * type nobody specified cannot be stored, and a new module adds its type here and
 * in one migration instead of inventing a name at runtime.
 *
 * The payload is JSON and stays a plain object of exact decimal **strings** and
 * ISO 8601 **instants**, for the same reason the DTOs are (S6): a consumer must not
 * have to guess the precision of a quantity it reads.
 */

/**
 * Every event type the outbox accepts. Block I1 publishes one event per posted
 * stock document (S22); catalog events are a follow-up and arrive as their own type.
 */
export const OUTBOX_EVENT_TYPES = ['inventory_document_posted'] as const;

/** One outbox event type of the closed set above. */
export type OutboxEventType = (typeof OUTBOX_EVENT_TYPES)[number];

/**
 * One row of the outbox, as a dispatcher reads it. `publishedAt` `null` marks a row
 * that is still pending; the payload keeps the shape its type defines (for example
 * `InventoryDocumentPostedPayload` in `inventory.ts`).
 */
export interface OutboxEvent {
  readonly id: string;
  readonly businessId: string;
  readonly type: OutboxEventType;
  readonly payload: Readonly<Record<string, unknown>>;
  /** Instant the change happened, ISO 8601 with timezone. */
  readonly occurredAt: string;
  /** Instant a dispatcher published it; `null` while it is still pending. */
  readonly publishedAt: string | null;
}
