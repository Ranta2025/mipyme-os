import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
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
import { SUPPORTED_CURRENCIES } from '../../../kernel/money';
import type {
  CatalogAuditEvent,
  CatalogProductType,
  CatalogTrackingMode,
} from '@mipyme-os/contracts';

/**
 * Schema of the catalog block (S8-S12, S14, S29-S34 and S15, S16, S35-S40).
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
 *   to change when lots and serial numbers arrive. A service and a combo are
 *   always `none` (S29, S32); the domain refuses the rest first.
 * - **Block C2 adds `catalog_variant` and `catalog_combo_component` and a
 *   nullable `catalog_barcode.variant_id`** (S30-S32, migration 0007), all with
 *   `business_id` and composite foreign keys like the rest of the block. A combo
 *   component is the one row the application deletes, because S32 replaces the
 *   list as a whole.
 * - **Products and variants share one SKU namespace per business** (S30), and no
 *   unique index can span two tables: migration 0007 adds a `BEFORE INSERT OR
 *   UPDATE OF sku` trigger on both tables that takes an advisory lock on
 *   `(business_id, lower(sku))` and refuses a collision with the other table with
 *   the same `23505` two concurrent creations produce. See the comment there for
 *   why that shape is race-safe.
 * - **Block C3 adds `catalog_price_list` and `catalog_price`** (S15, S16, S35-S40,
 *   migration 0008). A list is never deleted, exactly one is the default (partial
 *   unique index) and the default must be active. A price is the amount of one
 *   (list, product, variant, unit, currency) key for a half-open validity range:
 *   it is never updated in place nor deleted, the database refuses an overlap of
 *   two ranges of the same key (an `EXCLUDE USING gist` constraint that needs
 *   `btree_gist`, hand-written in the migration because `drizzle-kit` has no
 *   `EXCLUDE`), and the variant is tied to the product with a three-column key,
 *   which is why `catalog_variant` carries the unique index
 *   `(business_id, product_id, id)`.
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
 * A component without a variant needs a value for the `coalesce` of the unique
 * index, for the same reason: `null` never equals `null` in an index.
 */
const NO_VARIANT = '00000000-0000-0000-0000-000000000000';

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
 * Variants of a stockable product (S30).
 *
 * A variant is the combination of 1 to 5 attributes of its product, and that
 * combination is unique per product ignoring case and ignoring the order of the
 * keys. The database cannot compare a JSON object to itself in two orders, so the
 * domain computes `attributes_key` — the lower-cased canonical form, ordered — and
 * the unique index of the product is on that column: two concurrent creations of
 * the same combination leave exactly one winner, and the loser gets `23505`.
 *
 * `attributes` keeps the map the person wrote, so the screens show the names and
 * the case they expect; the check constraint only proves it is an object with 1
 * to 5 keys (PostgreSQL cannot count keys of a check expression with a
 * subquery, so the count goes through `jsonb_path_query_array`).
 *
 * The SKU is unique per business ignoring case **inside the catalog of variants**
 * and, through the hand-written trigger of migration 0007, never repeats a
 * product SKU: S30 puts both in one namespace.
 *
 * A variant is never deleted: it is deactivated and reactivated (S30), and a
 * deactivated variant is still reported by the combo view (S33).
 */
export const catalogVariant = pgTable(
  'catalog_variant',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id').notNull(),
    /** Only a stockable product has variants (S30); the kind is the domain's rule. */
    productId: uuid('product_id').notNull(),
    /** Trimmed; compared through `lower(sku)` and against the product SKUs (S30). */
    sku: text('sku').notNull(),
    name: text('name').notNull(),
    /** The map the person wrote, for example `{"Talla":"M","Color":"Rojo"}`. */
    attributes: jsonb('attributes').$type<Record<string, string>>().notNull(),
    /** Lower-cased canonical form of `attributes`; unique per product (S30). */
    attributesKey: text('attributes_key').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt,
  },
  (table) => [
    /** Target of the composite keys of a component and of a barcode (S6). */
    uniqueIndex('catalog_variant_business_id_id_unique').on(table.businessId, table.id),
    /**
     * Target of the price key that names the product and the variant together
     * (S40): migration 0008 references `(business_id, product_id, id)` so the
     * database, not only the use case, refuses a variant of another product.
     */
    uniqueIndex('catalog_variant_business_product_id_id_unique').on(
      table.businessId,
      table.productId,
      table.id,
    ),
    /** S30: one variant SKU per business, ignoring case, also after deactivation. */
    uniqueIndex('catalog_variant_business_sku_lower_unique').on(
      table.businessId,
      sql`lower(${table.sku})`,
    ),
    /** S30: one combination per product, and the same one on another product is fine. */
    uniqueIndex('catalog_variant_product_attributes_key_unique').on(
      table.businessId,
      table.productId,
      table.attributesKey,
    ),
    /** S6: the product belongs to the same business. */
    foreignKey({
      name: 'catalog_variant_product_fk',
      columns: [table.businessId, table.productId],
      foreignColumns: [catalogProduct.businessId, catalogProduct.id],
    }).onDelete('restrict'),
    check('catalog_variant_sku_length_check', sql`char_length(${table.sku}) between 1 and 40`),
    check('catalog_variant_name_length_check', sql`char_length(${table.name}) between 1 and 120`),
    check(
      'catalog_variant_attributes_key_length_check',
      sql`char_length(${table.attributesKey}) between 1 and 1024`,
    ),
    /**
     * S30: the map is an object with 1 to 5 keys. `jsonb_path_query_array` counts
     * them without a subquery, which a check constraint cannot hold.
     */
    check(
      'catalog_variant_attributes_check',
      sql`jsonb_typeof(${table.attributes}) = 'object' and jsonb_array_length(jsonb_path_query_array(${table.attributes}, '$.keyvalue().key')) between 1 and 5`,
    ),
    index('catalog_variant_business_idx').on(table.businessId),
    index('catalog_variant_product_idx').on(table.businessId, table.productId),
  ],
);

/**
 * One barcode of a product (S11, S31).
 *
 * A product has as many barcodes as it needs, each unique **per business** on the
 * exact code, and each may name the unit it stands for: a box code sells a box
 * even though stock is counted in the base unit. S31 adds the variant: a barcode
 * of a product with variants must name one, and a barcode of a product without
 * variants cannot, which the domain decides because the database would need to
 * count rows.
 *
 * The composite key keeps the variant inside the business. It does not repeat
 * `product_id` on purpose: the variant belongs to the product, and the pair is
 * checked by the use case, which reads the variant inside the barcode's product.
 *
 * A wrong code is deactivated, not deleted, so a scan that already happened keeps
 * its history.
 */
export const catalogBarcode = pgTable(
  'catalog_barcode',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id').notNull(),
    productId: uuid('product_id').notNull(),
    /** The variant the code stands for; `null` for a product without variants (S31). */
    variantId: uuid('variant_id'),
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
    /** S31, S6: the variant belongs to the same business. */
    foreignKey({
      name: 'catalog_barcode_variant_fk',
      columns: [table.businessId, table.variantId],
      foreignColumns: [catalogVariant.businessId, catalogVariant.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'catalog_barcode_unit_fk',
      columns: [table.businessId, table.unitId],
      foreignColumns: [catalogUnit.businessId, catalogUnit.id],
    }).onDelete('restrict'),
    check('catalog_barcode_code_length_check', sql`char_length(${table.code}) between 1 and 64`),
    index('catalog_barcode_product_idx').on(table.businessId, table.productId),
    index('catalog_barcode_variant_idx').on(table.businessId, table.variantId),
  ],
);

/**
 * The components of a combo (S32).
 *
 * A combo has no stock of its own: it is a list of 1 to 50 components, each one a
 * stockable or service product, optionally one of its variants, and a positive
 * quantity in the base unit of that component. The rules that need to look at the
 * component product — no nesting, no self-reference, a variant exactly when the
 * product has variants, a decimal quantity only for a product sold by weight —
 * belong to the domain, which receives the resolved facts; the database enforces
 * what a row can prove on its own:
 *
 * - **one row per (product, variant) pair**: `coalesce` folds a missing variant
 *   into a fixed uuid, because `null` never equals `null` in an index;
 * - **a positive quantity** (`numeric(18,4)`, never a `float`) and a combo that is
 *   not its own component;
 * - **`business_id` and composite keys** (S6): a component or a variant of
 *   another business cannot be named, and `business_id` is a prefix of every key
 *   and index.
 *
 * The list is replaced **as a whole** by one request that is audited with the old
 * and the new list in one transaction (S32, S33), which is why this table — and
 * only this one — carries `DELETE` for the application role.
 */
export const catalogComboComponent = pgTable(
  'catalog_combo_component',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id').notNull(),
    /** The combo product the component belongs to. */
    comboProductId: uuid('combo_product_id').notNull(),
    componentProductId: uuid('component_product_id').notNull(),
    /** `null` when the component product has no variants (S32). */
    componentVariantId: uuid('component_variant_id'),
    /** Exact decimal greater than zero, in the base unit of the component (S32). */
    quantity: numeric('quantity', { precision: 18, scale: 4 }).notNull(),
    /** Order of the list as the request sent it, so the view keeps it. */
    position: integer('position').notNull(),
    createdAt,
  },
  (table) => [
    /** S32: one row per (product, variant) pair of a combo. */
    uniqueIndex('catalog_combo_component_pair_unique').on(
      table.businessId,
      table.comboProductId,
      table.componentProductId,
      sql`coalesce(${table.componentVariantId}, ${sql.raw(`'${NO_VARIANT}'::uuid`)})`,
    ),
    /** S6: the combo belongs to the business. */
    foreignKey({
      name: 'catalog_combo_component_combo_product_fk',
      columns: [table.businessId, table.comboProductId],
      foreignColumns: [catalogProduct.businessId, catalogProduct.id],
    }).onDelete('restrict'),
    /** S6: so does the component product. */
    foreignKey({
      name: 'catalog_combo_component_product_fk',
      columns: [table.businessId, table.componentProductId],
      foreignColumns: [catalogProduct.businessId, catalogProduct.id],
    }).onDelete('restrict'),
    /** S6: the named variant too; `null` skips the check, which is the point. */
    foreignKey({
      name: 'catalog_combo_component_variant_fk',
      columns: [table.businessId, table.componentVariantId],
      foreignColumns: [catalogVariant.businessId, catalogVariant.id],
    }).onDelete('restrict'),
    check('catalog_combo_component_quantity_positive_check', sql`${table.quantity} > 0`),
    /** S32: a combo cannot be its own component; nesting is the domain's rule. */
    check(
      'catalog_combo_component_not_self_check',
      sql`${table.comboProductId} <> ${table.componentProductId}`,
    ),
    check('catalog_combo_component_position_check', sql`${table.position} >= 0`),
    index('catalog_combo_component_combo_idx').on(table.businessId, table.comboProductId),
    index('catalog_combo_component_product_idx').on(table.businessId, table.componentProductId),
  ],
);

/**
 * Price lists of the business (S15, S35).
 *
 * A list is a name, a default flag and an active state; it is never deleted, it is
 * deactivated and reactivated. The name is unique per business **ignoring case**,
 * so two concurrent creations leave one winner and the loser gets `23505`, which
 * the adapter turns into the 409 of the contract.
 *
 * **Exactly one default** once any list exists (S35): a partial unique index on
 * `(business_id) where is_default` is what a check constraint cannot express, and
 * the check `default implies active` keeps the flag on a list that can be used.
 * The first list a business creates becomes the default in the same transaction
 * that inserts it; moving the flag is one transaction that clears the old one and
 * sets the new one, so the index never sees two.
 */
export const catalogPriceList = pgTable(
  'catalog_price_list',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id').notNull(),
    /** Trimmed; compared through `lower(name)` (S35). */
    name: text('name').notNull(),
    /** The list the API uses when a request names none (S35). */
    isDefault: boolean('is_default').notNull().default(false),
    /** A list is deactivated, never deleted, and the default cannot be (S35). */
    isActive: boolean('is_active').notNull().default(true),
    createdAt,
  },
  (table) => [
    /** Target of the composite keys of the prices of the list (S6). */
    uniqueIndex('catalog_price_list_business_id_id_unique').on(table.businessId, table.id),
    /** S35: one name per business, ignoring case, also after deactivation. */
    uniqueIndex('catalog_price_list_business_name_lower_unique').on(
      table.businessId,
      sql`lower(${table.name})`,
    ),
    /**
     * S35: one default per business. Partial, because a check constraint cannot
     * count rows and a plain unique index would allow only one row at all.
     */
    uniqueIndex('catalog_price_list_single_default_unique')
      .on(table.businessId)
      .where(sql`${table.isDefault}`),
    check('catalog_price_list_name_length_check', sql`char_length(${table.name}) between 1 and 80`),
    /** S35: the default is a list that can be used. */
    check(
      'catalog_price_list_default_active_check',
      sql`not ${table.isDefault} or ${table.isActive}`,
    ),
    index('catalog_price_list_business_idx').on(table.businessId),
  ],
);

/**
 * The history of prices (S15, S36, S37).
 *
 * One row is the amount of one (list, product, variant, unit, currency) key for
 * the half-open range [`valid_from`, `valid_to`); `valid_to` `null` means the
 * price is still open. A price is **never updated in place and never deleted**:
 * setting a new one closes the open price of the key at the new start and inserts
 * the new row in one transaction, and ending a price only writes `valid_to`.
 *
 * The keys that keep the history honest:
 *
 * - **no overlap in time** for the same key, enforced by an exclusion constraint
 *   hand-written in migration 0008, so two concurrent writes leave one winner
 *   (the loser gets `23P01`, the 409 of `overlappingPrice`). The key folds a
 *   missing variant into a fixed uuid, because `null` never equals `null` in an
 *   index: two product-level prices of a key cannot overlap either, and a
 *   variant price does not collide with the product-level one (S36).
 * - **the variant belongs to the product**: the composite foreign key names
 *   `(business_id, product_id, variant_id)` against
 *   `catalog_variant (business_id, product_id, id)` — the reason migration 0008
 *   adds that unique index — so a variant of another product is impossible, not
 *   only refused by the use case (S40).
 * - **the amount is exact**: `numeric(24,8)` greater than or equal to zero, never
 *   a `float` (S6, S36), and the currency is one of the kernel set.
 * - **the range is ordered**: `valid_to` is `null` or later than `valid_from`.
 *
 * `actor_user_id` records who set the price (S16); the audit trail records the
 * old and new amount and currency as well.
 */
export const catalogPrice = pgTable(
  'catalog_price',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id').notNull(),
    priceListId: uuid('price_list_id').notNull(),
    productId: uuid('product_id').notNull(),
    /** `null` is a product-level price: it applies to every variant (S36). */
    variantId: uuid('variant_id'),
    /** The base unit of the product or a unit with a conversion to it (S36). */
    unitId: uuid('unit_id').notNull(),
    /** One of the kernel currencies (S4, S36); nothing is converted. */
    currency: text('currency').notNull(),
    /** Exact decimal >= 0, `numeric(24,8)`, never a `number` (S6, S36). */
    amount: numeric('amount', { precision: 24, scale: 8 }).notNull(),
    /** Start of the range, inclusive (S36). */
    validFrom: timestamp('valid_from', { withTimezone: true, mode: 'date' }).notNull(),
    /** End of the range, exclusive; `null` while the price is open (S36). */
    validTo: timestamp('valid_to', { withTimezone: true, mode: 'date' }),
    createdAt,
    /** The user that set the price (S16); the FK is in the migration. */
    actorUserId: uuid('actor_user_id').notNull(),
  },
  (table) => [
    uniqueIndex('catalog_price_business_id_id_unique').on(table.businessId, table.id),
    /** S6: the list belongs to the same business (S35). */
    foreignKey({
      name: 'catalog_price_price_list_fk',
      columns: [table.businessId, table.priceListId],
      foreignColumns: [catalogPriceList.businessId, catalogPriceList.id],
    }).onDelete('restrict'),
    /** S6: so does the product. */
    foreignKey({
      name: 'catalog_price_product_fk',
      columns: [table.businessId, table.productId],
      foreignColumns: [catalogProduct.businessId, catalogProduct.id],
    }).onDelete('restrict'),
    /**
     * S36, S40: the variant belongs to the product of the price. `null` skips the
     * check, which is what a product-level price needs.
     */
    foreignKey({
      name: 'catalog_price_variant_fk',
      columns: [table.businessId, table.productId, table.variantId],
      foreignColumns: [catalogVariant.businessId, catalogVariant.productId, catalogVariant.id],
    }).onDelete('restrict'),
    /** S6: so does the unit. */
    foreignKey({
      name: 'catalog_price_unit_fk',
      columns: [table.businessId, table.unitId],
      foreignColumns: [catalogUnit.businessId, catalogUnit.id],
    }).onDelete('restrict'),
    /** S36: only a currency of the kernel set is a price. */
    check(
      'catalog_price_currency_check',
      sql`${table.currency} in (${sql.raw(sqlLiteralList(SUPPORTED_CURRENCIES))})`,
    ),
    /** S36: a price is never negative. */
    check('catalog_price_amount_check', sql`${table.amount} >= 0`),
    /** S36: the range is ordered; an open price has no end. */
    check(
      'catalog_price_validity_check',
      sql`${table.validTo} is null or ${table.validTo} > ${table.validFrom}`,
    ),
    /** The prices of one list and the resolution of a product read these. */
    index('catalog_price_business_list_idx').on(table.businessId, table.priceListId),
    index('catalog_price_product_idx').on(table.businessId, table.productId),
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
