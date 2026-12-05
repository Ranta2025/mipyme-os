import { boolean, pgTable, uuid } from 'drizzle-orm/pg-core';
import type { UserRole } from '@mipyme-os/contracts';
import { text } from 'drizzle-orm/pg-core';

/**
 * Read-only projections of the two identity tables the inventory block has to read
 * (S17, S24).
 *
 * Why projections instead of the identity module's schema: a module is reachable only
 * through its `index.ts` (`.dependency-cruiser.cjs`, `api-module-internals-are-private`),
 * and the identity vertical exports neither table. The catalog solved the same need for
 * `identity_user` with its own projection (`catalog-actor.table.ts`), and this is the
 * same shape for the same reason: the columns the block reads, no write path, and no
 * `drizzle-kit` target — the block's schema is `inventory.schema.ts`, so a migration can
 * never be generated from this file.
 *
 * `branch` is read to answer the `404` of the contract before the composite foreign key
 * of migration 0009 answers a `23503`: a warehouse belongs to a branch **of its own
 * business** (S17), and the key `(business_id, branch_id) → branch(business_id, id)`
 * already expresses the isolation, so the read only chooses the answer.
 */
export const identityUserView = pgTable('identity_user', {
  id: uuid('id').primaryKey(),
  businessId: uuid('business_id').notNull(),
  role: text('role').$type<UserRole>().notNull(),
  isActive: boolean('is_active').notNull(),
});

export const branchView = pgTable('branch', {
  id: uuid('id').primaryKey(),
  businessId: uuid('business_id').notNull(),
  isActive: boolean('is_active').notNull(),
});
