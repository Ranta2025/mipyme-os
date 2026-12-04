import { boolean, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import type { UserRole } from '@mipyme-os/contracts';

/**
 * Read-only projection of `identity_user`, for the three columns the catalog has
 * to read on every request (S12, decision 0007): the business, the role and the
 * active flag.
 *
 * Why a projection instead of the identity module's schema: a module is reachable
 * only through its `index.ts` (`.dependency-cruiser.cjs`,
 * `api-module-internals-are-private`), and the identity vertical does not export
 * its table. Reading the actor is a need every later module has, so the catalog
 * declares the columns it uses and never writes here; the migration owns the real
 * table, its constraints and its indexes, and this file has no write path.
 *
 * `drizzle-kit` is not pointed at this file — the schema of the catalog block is
 * `catalog.schema.ts` — so it can never generate a migration from it.
 */
export const identityUserView = pgTable('identity_user', {
  id: uuid('id').primaryKey(),
  businessId: uuid('business_id').notNull(),
  role: text('role').$type<UserRole>().notNull(),
  isActive: boolean('is_active').notNull(),
});
