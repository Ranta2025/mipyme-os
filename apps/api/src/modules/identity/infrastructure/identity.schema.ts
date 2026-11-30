import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { UserRole } from '@mipyme-os/contracts';
import type { AuditEvent } from '../domain/audit';

/**
 * Schema of the identity block (S9).
 *
 * `drizzle-kit generate` turns this file into versioned SQL under
 * `apps/api/drizzle`; the SQL is what runs, and it is reviewed like code. The
 * reviewers of this file should know three things it enforces on purpose:
 *
 * - `business.install_key` with its unique constraint is the whole "one business
 *   per install" rule: two concurrent setups cannot both insert, so exactly one
 *   wins (S2). A check constraint keeps the key at 1 so no one can bypass the
 *   rule by writing a different value.
 * - usernames are unique **ignoring case**, with an index on `lower(username)`;
 *   storing the username as typed keeps the display form, and the index is what
 *   makes the rule real (S3). The index does not care about `is_active`, so a
 *   deactivated username stays taken (S21).
 * - there is exactly one `owner` per business (S11): a partial unique index on
 *   `business_id` where `role = 'owner'` makes a second owner impossible, even
 *   for two concurrent transactions, and setup is the only path that inserts
 *   one. A check constraint keeps that owner active, so no request can
 *   deactivate it; removing the role is refused by the API inside the same
 *   transaction, because a check constraint cannot tell a role change from a
 *   legitimate one.
 * - `identity_audit_log` is append-only: a trigger rejects UPDATE and DELETE, and
 *   every identity table refuses TRUNCATE (and a `... CASCADE` that reaches the
 *   trail), so no code path — present or future — can rewrite it (S7).
 */

const createdAt = timestamp('created_at', { withTimezone: true, mode: 'date' })
  .notNull()
  .defaultNow();

export const business = pgTable(
  'business',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    /** Always 1: the unique constraint below is what makes the install single. */
    installKey: integer('install_key').notNull().default(1),
    createdAt,
  },
  (table) => [
    uniqueIndex('business_single_install_unique').on(table.installKey),
    check('business_single_install_check', sql`${table.installKey} = 1`),
  ],
);

export const identityUser = pgTable(
  'identity_user',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'restrict' }),
    fullName: text('full_name').notNull(),
    /** As typed; uniqueness and lookup go through `lower(username)`. */
    username: text('username').notNull(),
    passwordHash: text('password_hash').notNull(),
    role: text('role').$type<UserRole>().notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt,
  },
  (table) => [
    uniqueIndex('identity_user_username_lower_unique').on(sql`lower(${table.username})`),
    check(
      'identity_user_role_check',
      sql`${table.role} in ('owner', 'admin', 'cashier', 'warehouse')`,
    ),
    /** S11: one owner per business, whatever the concurrency. */
    uniqueIndex('identity_user_single_owner_unique')
      .on(table.businessId)
      .where(sql`${table.role} = 'owner'`),
    /** S11: the owner cannot be deactivated, so it is always active. */
    check('identity_user_owner_active_check', sql`${table.role} <> 'owner' or ${table.isActive}`),
    index('identity_user_business_idx').on(table.businessId),
  ],
);

export const identitySession = pgTable(
  'identity_session',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => identityUser.id, { onDelete: 'cascade' }),
    /** SHA-256 of the opaque token: the token itself is never stored (S6). */
    tokenHash: text('token_hash').notNull(),
    createdAt,
    lastUsedAt: timestamp('last_used_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }),
  },
  (table) => [
    uniqueIndex('identity_session_token_hash_unique').on(table.tokenHash),
    index('identity_session_user_idx').on(table.userId),
  ],
);

export const identityAuditLog = pgTable(
  'identity_audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Null only for a failed login of a username that does not exist. */
    businessId: uuid('business_id').references(() => business.id, { onDelete: 'restrict' }),
    event: text('event').$type<AuditEvent>().notNull(),
    actorUserId: uuid('actor_user_id').references(() => identityUser.id, {
      onDelete: 'restrict',
    }),
    /**
     * The user a user-management event is about (S16). Null for the events of
     * the auth flow, which name their user in `username`.
     */
    targetUserId: uuid('target_user_id').references(() => identityUser.id, {
      onDelete: 'restrict',
    }),
    /** Role before and after a role change; both null for every other event (S16). */
    oldRole: text('old_role').$type<UserRole>(),
    newRole: text('new_role').$type<UserRole>(),
    username: text('username'),
    address: text('address'),
    occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (table) => [
    /**
     * The events of S7 (auth), S16 (user management) and the throttled attempt of
     * S24. The list lives in the database too, so an event name that nobody
     * specified cannot be stored by accident and the audit screen can switch on a
     * closed set.
     */
    check(
      'identity_audit_log_event_check',
      sql`${table.event} in ('setup', 'login_succeeded', 'login_failed', 'logout', 'user_created', 'user_name_changed', 'user_role_changed', 'user_deactivated', 'user_reactivated', 'user_password_reset', 'own_password_changed', 'password_change_failed', 'attempt_throttled')`,
    ),
    /** A role change carries both roles; every other event carries none (S16). */
    check(
      'identity_audit_log_role_change_check',
      sql`(${table.oldRole} is null) = (${table.newRole} is null)`,
    ),
    check(
      'identity_audit_log_role_values_check',
      sql`(${table.oldRole} is null or ${table.oldRole} in ('owner', 'admin', 'cashier', 'warehouse')) and (${table.newRole} is null or ${table.newRole} in ('owner', 'admin', 'cashier', 'warehouse'))`,
    ),
    index('identity_audit_log_event_idx').on(table.event, table.occurredAt),
    index('identity_audit_log_target_user_idx').on(table.targetUserId),
    index('identity_audit_log_username_idx').on(table.username),
    index('identity_audit_log_address_idx').on(table.address),
  ],
);
