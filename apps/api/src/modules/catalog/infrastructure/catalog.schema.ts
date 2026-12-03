import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  CATALOG_AUDIT_EVENTS,
  CATALOG_AUDIT_TARGET_KINDS,
  CATALOG_PRODUCT_TYPES,
  CATALOG_TRACKING_MODES,
} from '@mipyme-os/contracts';
import type {
  CatalogAuditEvent,
  CatalogProductType,
  CatalogTrackingMode,
} from '@mipyme-os/contracts';

/**
 * Schema of the catalog block (S8-S12).
 *
 * `drizzle-kit generate` turns this file into versioned SQL under
 * `apps/api/drizzle`; the SQL is what runs and it is reviewed like code. What a
 * reviewer should know before reading the rest:
 *
 * - **Everything hangs from `business_id`** (S6): an id of another business must
 *   answer 404, and a row of another business must be impossible to link. Every
 *   child references its parent with a **composite** foreign key
 *   `(business_id, parent_id) → (business_id, id)`, and each table carries the
 *   unique index `(business_id, id)` that makes such a key possible. A product of
 *   one business can therefore never name a category, a unit or a barcode of
 *   another one, whatever the request body says.
 * - **The business itself and `identity_user` are not referenced here.** Those
 *   tables belong to the identity module and no module imports another's
 *   internals (`api-module-internals-are-private`). Their two foreign keys —
 *   `catalog_*.business_id → business(id)` and
 *   `catalog_audit_log.actor_user_id → identity_user(id)`, both `on delete
 *   restrict` — are written in the same migration as hand-written SQL, next to
 *   the append-only trigger of the audit table (the same pattern as migrations
 *   0001 and 0002). Being single-column, those two keys cannot open a hole in the
 *   isolation: they only say that the business and the actor exist.
 * - **Uniqueness is decided by the database**, so two concurrent creations leave
 *   exactly one winner and the loser gets `23505`, which the adapter turns into
 *   the 409 of the contract: the SKU ignoring case per business (S10), the sibling
 *   category name ignoring case (S8, root level included through `coalesce`), the
 *   unit name and symbol ignoring case (S9), the exact barcode code per business
 *   (S11) and the conversion pair (S9).
 * - **Nothing is deleted**: no table has a deletion path, the application role
 *   gets no `DELETE` on any of them, and a product, a category, a unit and a
 *   barcode are deactivated and reactivated instead (S8, S10).
 * - **`catalog_audit_log` is append-only** (S12): a trigger rejects `UPDATE` and
 *   `DELETE` and another one rejects `TRUNCATE`, both hand-written in the same
 *   migration.
 * - **Quantities and factors are `numeric`, never `double precision`** (S6, S9):
 *   the factor is `numeric(18,8)` and greater than zero.
 * - **`catalog_product.type` has a `stockable`-only check that a later migration
 *   rewrites**: S14 adds services, combos and variants by dropping and recreating
 *   `catalog_product_type_check`, so no row can carry a kind nobody implemented
 *   today.
 * - **`tracking_mode` exists now and is set by I1/I2** (S10): `none`, `lot` or
 *   `serial`, with `none` as the default, so the rest of the catalog does not have
 *   to change when lots and serial numbers arrive.
 */

const createdAt = timestamp('created_at', { withTimezone: true, mode: 'date' })
  .notNull()
  .defaultNow();

/** `'a', 'b', 'c'` for a check constraint built from a closed set of the contract. */
function sqlLiteralList(values: readonly string[]): string {
  return values.map((value) => `'${value}'`).join(', ');
}

/** The root of the category tree needs a value for the `coalesce` of the unique index. */
const NO_PARENT = '00000000-0000-0000-0000-000000000000';

/**
 * Categories of the business, as a tree (S8).
 *
 * A category is never deleted: it is deactivated and its products and children
 * stay where they are. The name is unique **among its siblings** ignoring case,
 * also at the root level, which is why the index folds a missing parent into a
 * fixed uuid: `null` never equals `null` in an index, and without that fold two
 * root categories could share a name.
 */
export const catalogCategory = pgTable(
  'catalog_category',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id').notNull(),
    /** `null` for a root category; the composite key keeps it in the business. */
    parentId: uuid('parent_id'),
    /** Trimmed; compared through `lower(name)` among its siblings. */
    name: text('name').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt,
  },
  (table) => [
    /** Target of the composite keys of the children (S6). */
    uniqueIndex('catalog_category_business_id_id_unique').on(table.businessId, table.id),
    /** S8: one name per parent, ignoring case, root level included. */
    uniqueIndex('catalog_category_sibling_name_lower_unique').on(
      table.businessId,
      sql`coalesce(${table.parentId}, ${sql.raw(`'${NO_PARENT}'::uuid`)})`,
      sql`lower(${table.name})`,
    ),
    /** S6: the parent belongs to the same business. */
    foreignKey({
      name: 'catalog_category_parent_fk',
      columns: [table.businessId, table.parentId],
      foreignColumns: [table.businessId, table.id],
    }).onDelete('restrict'),
    check('catalog_category_name_length_check', sql`char_length(${table.name}) between 1 and 80`),
    /** S8: a category cannot be its own parent; the deeper cycles are refused by the API. */
    check('catalog_category_not_own_parent_check', sql`${table.parentId} is distinct from ${table.id}`),
    index('catalog_category_business_idx').on(table.businessId),
    index('catalog_category_parent_idx').on(table.businessId, table.parentId),
  ],
);

/**
 * Units of the business (S9): the base unit of a product and the boxes, pounds
 * and kilograms it is sold in.
 *
 * Name and symbol are unique per business ignoring case. A unit is deactivated,
 * never deleted.
 */
export const catalogUnit = pgTable(
  'catalog_unit',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id').notNull(),
    /** Trimmed; compared through `lower(name)`. */
    name: text('name').notNull(),
    /** Short form the screens show ("kg", "cj"); unique per business ignoring case. */
    symbol: text('symbol').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt,
  },
  (table) => [
    uniqueIndex('catalog_unit_business_id_id_unique').on(table.businessId, table.id),
    uniqueIndex('catalog_unit_business_name_lower_unique').on(
      table.businessId,
      sql`lower(${table.name})`,
    ),
    uniqueIndex('catalog_unit_business_symbol_lower_unique').on(
      table.businessId,
      sql`lower(${table.symbol})`,
    ),
    check('catalog_unit_name_length_check', sql`char_length(${table.name}) between 1 and 40`),
    check('catalog_unit_symbol_length_check', sql`char_length(${table.symbol}) between 1 and 10`),
    index('catalog_unit_business_idx').on(table.businessId),
  ],
);

/**
 * How many units of one unit another one holds (S9): a box of 12 units is
 * `from_unit = caja`, `to_unit = unidad`, `factor = 12`.
 *
 * The factor is a `numeric(18,8)` greater than zero, an exact decimal and never a
 * `float`. A conversion that stock or a document uses cannot change; a new one is
 * added instead, so the old rows stay for history.
 */
export const catalogUnitConversion = pgTable(
  'catalog_unit_conversion',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id').notNull(),
    fromUnitId: uuid('from_unit_id').notNull(),
    toUnitId: uuid('to_unit_id').notNull(),
    /** Exact decimal, greater than zero: `numeric`, never `number` (S9). */
    factor: numeric('factor', { precision: 18, scale: 8 }).notNull(),
    createdAt,
  },
  (table) => [
    uniqueIndex('catalog_unit_conversion_business_id_id_unique').on(table.businessId, table.id),
    foreignKey({
      name: 'catalog_unit_conversion_from_unit_fk',
      columns: [table.businessId, table.fromUnitId],
      foreignColumns: [catalogUnit.businessId, catalogUnit.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'catalog_unit_conversion_to_unit_fk',
      columns: [table.businessId, table.toUnitId],
      foreignColumns: [catalogUnit.businessId, catalogUnit.id],
    }).onDelete('restrict'),
    /** S9: one conversion per ordered pair; the pair is not its own reverse. */
    uniqueIndex('catalog_unit_conversion_pair_unique').on(
      table.businessId,
      table.fromUnitId,
      table.toUnitId,
    ),
    check('catalog_unit_conversion_factor_positive_check', sql`${table.factor} > 0`),
    check(
      'catalog_unit_conversion_distinct_units_check',
      sql`${table.fromUnitId} <> ${table.toUnitId}`,
    ),
    index('catalog_unit_conversion_business_idx').on(table.businessId),
  ],
);

/**
 * Products of the business (S10).
 *
 * `sku` is unique per business ignoring case; `base_unit_id` is the unit stock is
 * counted in, so every quantity of the product is stored in it (S9).
 * `soldByWeight` is what allows a decimal quantity. `type` is `stockable` for now
 * (S14 extends the check) and `tracking_mode` is reserved for I1/I2. A product is
 * never deleted: it is deactivated.
 */
export const catalogProduct = pgTable(
  'catalog_product',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id').notNull(),
    /** Trimmed; compared through `lower(sku)` (S10). */
    sku: text('sku').notNull(),
    name: text('name').notNull(),
    categoryId: uuid('category_id'),
    baseUnitId: uuid('base_unit_id').notNull(),
    type: text('type').$type<CatalogProductType>().notNull().default('stockable'),
    trackingMode: text('tracking_mode').$type<CatalogTrackingMode>().notNull().default('none'),
    soldByWeight: boolean('sold_by_weight').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    createdAt,
  },
  (table) => [
    uniqueIndex('catalog_product_business_id_id_unique').on(table.businessId, table.id),
    /** S10: one SKU per business, ignoring case, also after deactivation. */
    uniqueIndex('catalog_product_business_sku_lower_unique').on(
      table.businessId,
      sql`lower(${table.sku})`,
    ),
    foreignKey({
      name: 'catalog_product_category_fk',
      columns: [table.businessId, table.categoryId],
      foreignColumns: [catalogCategory.businessId, catalogCategory.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'catalog_product_base_unit_fk',
      columns: [table.businessId, table.baseUnitId],
      foreignColumns: [catalogUnit.businessId, catalogUnit.id],
    }).onDelete('restrict'),
    check('catalog_product_sku_length_check', sql`char_length(${table.sku}) between 1 and 40`),
    check('catalog_product_name_length_check', sql`char_length(${table.name}) between 1 and 120`),
    /**
     * S10: `stockable` only, in a named constraint S14 drops and recreates when
     * services, combos and variants arrive, so a kind nobody implemented cannot be
     * stored today and no later value needs a migration of this one.
     */
    check(
      'catalog_product_type_check',
      sql`${table.type} in (${sql.raw(sqlLiteralList(CATALOG_PRODUCT_TYPES))})`,
    ),
    /** S10: the three reserved tracking modes of I1/I2. */
    check(
      'catalog_product_tracking_mode_check',
      sql`${table.trackingMode} in (${sql.raw(sqlLiteralList(CATALOG_TRACKING_MODES))})`,
    ),
    index('catalog_product_business_idx').on(table.businessId),
    index('catalog_product_category_idx').on(table.businessId, table.categoryId),
    index('catalog_product_base_unit_idx').on(table.businessId, table.baseUnitId),
  ],
);

/**
 * Barcodes of a product (S11).
 *
 * A product has as many barcodes as it needs, each unique **per business** on the
 * exact code, and each may name the unit it stands for: a box code sells a box
 * even though stock is counted in the base unit. A wrong code is deactivated, not
 * deleted, so a scan that already happened keeps its history.
 */
export const catalogBarcode = pgTable(
  'catalog_barcode',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id').notNull(),
    productId: uuid('product_id').notNull(),
    /** The unit the code stands for; `null` means the base unit of the product. */
    unitId: uuid('unit_id'),
    /** Trimmed; unique per business on the exact value (S11). */
    code: text('code').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt,
  },
  (table) => [
    uniqueIndex('catalog_barcode_business_id_id_unique').on(table.businessId, table.id),
    /** S11: one code per business. */
    uniqueIndex('catalog_barcode_business_code_unique').on(table.businessId, table.code),
    foreignKey({
      name: 'catalog_barcode_product_fk',
      columns: [table.businessId, table.productId],
      foreignColumns: [catalogProduct.businessId, catalogProduct.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'catalog_barcode_unit_fk',
      columns: [table.businessId, table.unitId],
      foreignColumns: [catalogUnit.businessId, catalogUnit.id],
    }).onDelete('restrict'),
    check('catalog_barcode_code_length_check', sql`char_length(${table.code}) between 1 and 64`),
    index('catalog_barcode_product_idx').on(table.businessId, table.productId),
  ],
);

/**
 * Every catalog change, with who, when and the old and new values (S12).
 *
 * Append-only: the migration adds the triggers that reject `UPDATE` and `DELETE`
 * (and `TRUNCATE`), the application role gets only `SELECT` and `INSERT`, and no
 * code path updates or deletes a row. A row is written in the same transaction as
 * the change it describes, so a rollback takes the record with it.
 *
 * `target_kind` plus `target_id` name the row the event is about; the target is
 * one of five kinds, so no single foreign key can point at it. `old_values` is
 * `null` only for an event that creates a target.
 */
export const catalogAuditLog = pgTable(
  'catalog_audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id').notNull(),
    event: text('event').$type<CatalogAuditEvent>().notNull(),
    /** The signed-in user that made the change; the FK is in the migration. */
    actorUserId: uuid('actor_user_id').notNull(),
    targetKind: text('target_kind').notNull(),
    targetId: uuid('target_id').notNull(),
    /** Previous state, or `null` when the change created the target. */
    oldValues: jsonb('old_values').$type<Record<string, string | boolean | null>>(),
    /** New state; a quantity or a factor stays an exact decimal string. */
    newValues: jsonb('new_values').$type<Record<string, string | boolean | null>>(),
    occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    /** S12: a closed set of events, so a name nobody specified cannot be stored. */
    check(
      'catalog_audit_log_event_check',
      sql`${table.event} in (${sql.raw(sqlLiteralList(CATALOG_AUDIT_EVENTS))})`,
    ),
    /** S12: a closed set of targets, matching the five catalog tables. */
    check(
      'catalog_audit_log_target_kind_check',
      sql`${table.targetKind} in (${sql.raw(sqlLiteralList(CATALOG_AUDIT_TARGET_KINDS))})`,
    ),
    /** A row always keeps something: a creation has new values, a change has both. */
    check(
      'catalog_audit_log_values_check',
      sql`${table.oldValues} is not null or ${table.newValues} is not null`,
    ),
    /** The keyset page of S12: one business, newest first, with the id as tiebreak. */
    index('catalog_audit_log_business_occurred_idx').on(
      table.businessId,
      table.occurredAt,
      table.id,
    ),
    index('catalog_audit_log_target_idx').on(
      table.businessId,
      table.targetKind,
      table.targetId,
    ),
    index('catalog_audit_log_actor_idx').on(table.actorUserId),
  ],
);
