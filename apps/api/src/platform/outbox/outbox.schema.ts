import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { OUTBOX_EVENT_TYPES, type OutboxEventType } from '@mipyme-os/contracts';

/**
 * The shared outbox (S22): one row per business event, written **in the same
 * transaction** as the change it announces.
 *
 * Every module publishes here, so the table lives in the platform and not inside a
 * feature. A row starts pending (`published_at` `null`) and keeps the instant it was
 * published, so the table is also the delivery log; the partial index below is the
 * dispatcher's queue and stays small as rows are published.
 *
 * The application role gets `SELECT`, `INSERT` and `UPDATE`, and the `UPDATE` is for
 * `published_at` alone: a trigger of the migration refuses a statement that changes
 * anything else, so a published event cannot be rewritten after the fact.
 *
 * `business_id` points at the identity module's `business` table, so the foreign key
 * is written by hand in the migration, like the rest of the cross-module keys (S6).
 */
export const outboxEvent = pgTable(
  'outbox_event',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id').notNull(),
    type: text('type').$type<OutboxEventType>().notNull(),
    /** The event itself, as the object its type defines (S22). */
    payload: jsonb('payload').$type<Readonly<Record<string, unknown>>>().notNull(),
    /** Instant the change happened; the dispatcher's order. */
    occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    /** Instant a dispatcher published it; `null` while it is pending. */
    publishedAt: timestamp('published_at', { withTimezone: true, mode: 'date' }),
  },
  (table) => [
    /** S22: a closed set of event types, so a name nobody specified cannot be stored. */
    check(
      'outbox_event_type_check',
      sql`${table.type} in (${sql.raw(OUTBOX_EVENT_TYPES.map((type) => `'${type}'`).join(', '))})`,
    ),
    /** The dispatcher's queue: pending events, oldest first, and only those. */
    index('outbox_event_pending_idx')
      .on(table.occurredAt, table.id)
      .where(sql`${table.publishedAt} is null`),
    /** The delivery log of one business, newest first. */
    index('outbox_event_business_occurred_idx').on(table.businessId, table.occurredAt, table.id),
  ],
);
