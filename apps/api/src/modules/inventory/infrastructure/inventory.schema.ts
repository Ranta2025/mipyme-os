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
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  INVENTORY_AUDIT_EVENTS,
  INVENTORY_AUDIT_TARGET_KINDS,
  INVENTORY_DOCUMENT_STATUSES,
  INVENTORY_DOCUMENT_TYPES,
  type InventoryAuditEvent,
  type InventoryDocumentStatus,
  type InventoryDocumentType,
} from '@mipyme-os/contracts';
import { SUPPORTED_CURRENCIES } from '../../../kernel/money';

/**
 * Schema of the inventory block (S17-S25).
 *
 * `drizzle-kit generate` turns this file into versioned SQL under
 * `apps/api/drizzle`; the SQL is what runs and it is reviewed like code. What a
 * reviewer should know before reading the rest:
 *
 * - **Everything hangs from `business_id`** (S6): every child references its parent
 *   with a **composite** foreign key `(business_id, parent_id) → (business_id, id)`,
 *   and each table carries the unique index `(business_id, id)` such a key needs.
 *   The keys that point at another module — `business`, `identity_user`, the
 *   identity `branch`, `catalog_product`, `catalog_unit` and `catalog_variant` —
 *   cannot be written here, because no module imports another's internals: they are
 *   hand-written in migration 0009, exactly like migration 0006 did for `business`
 *   and `identity_user`. Being composite where the parent allows it, they keep every
 *   row inside one business: a balance, a document line, a layer and a kardex row
 *   can never name a warehouse, a product or a variant of another business.
 * - **Quantities are `numeric(18,4)` and costs `numeric(24,8)`, never `float`**
 *   (S6, S18, S19), and the domain refuses a value the column cannot hold before the
 *   driver does.
 * - **Every stock balance row is the lock target of its key** (S18, S20): the unique
 *   index on `(business_id, warehouse_id, product_id, coalesce(variant_id, zero))`
 *   is what `SELECT … FOR UPDATE` reads, and a missing variant is folded into a fixed
 *   uuid because `null` never equals `null` in an index.
 * - **The balance is a cache**: the stock of a key is the sum of its kardex rows, and
 *   the row here makes that sum cheap and gives the movements something to lock.
 * - **The quantity of a balance has no check for a lower bound on purpose** (S23):
 *   the owner may allow negative stock, and a check constraint cannot read a setting
 *   of another table. Non-negativity is enforced by the use case under the lock of
 *   the balance row (S20) and, for the default, by `inventory_settings` staying on
 *   `false`; the `CHECK (quantity >= 0)` an earlier draft had would have refused the
 *   documented negative-stock path.
 * - **Nothing is deleted**: no table has a deletion path, the application role gets
 *   no `DELETE` on any of them, and a warehouse is deactivated and reactivated (S17).
 * - **Documents, their lines, the kardex and the audit trail are append-only**
 *   (S18, S21, S22): a trigger of the migration rejects `UPDATE` and `DELETE` and
 *   another one rejects `TRUNCATE`. A document is never edited; a mistake is
 *   corrected by a `reversal`.
 * - **A document is reversed at most once**: a partial unique index on
 *   `(business_id, reverses_document_id)` is what a check constraint cannot express,
 *   so two concurrent reversals leave one winner (S21).
 * - **Numbers are sequential per business and type**: `inventory_document_counter`
 *   holds the last number of each `(business, type)` pair and the posting locks it
 *   before it reads, which is what makes two concurrent receipts get 1 and 2 instead
 *   of both getting 1. The unique index on `(business_id, type, number)` is the
 *   database's own guarantee.
 * - **The FIFO order of S19 is an index**: `(business_id, warehouse_id, product_id,
 *   coalesce(variant_id, zero), received_at, id)` partial on
 *   `quantity_remaining > 0` is the order the consumption reads, oldest first, and a
 *   layer at zero leaves it.
 * - **A kardex row always names its document** (S18): `document_id` is `NOT NULL`
 *   with a composite key to `inventory_document`, so a stock exit without a document
 *   is impossible in the database, not only in the use case.
 */

const createdAt = timestamp('created_at', { withTimezone: true, mode: 'date' })
  .notNull()
  .defaultNow();

/** `'a', 'b', 'c'` for a check constraint built from a closed set of the contract. */
function sqlLiteralList(values: readonly string[]): string {
  return values.map((value) => `'${value}'`).join(', ');
}

/**
 * A stock key without a variant needs a value for the `coalesce` of its unique
 * index, because `null` never equals `null` in an index.
 */
const NO_VARIANT = '00000000-0000-0000-0000-000000000000';

/**
 * The warehouses of the branches (S17).
 *
 * Several per branch, each with a name unique in its branch **ignoring case**: the
 * index folds `lower(name)`, so "Central" and "central" are the same warehouse and
 * two concurrent creations leave one winner (`23505`, the 409 of the contract).
 *
 * **Exactly one default per business** once any warehouse exists: a partial unique
 * index on `(business_id) where is_default` is what a check constraint cannot
 * express. The check `default implies active` keeps the flag on a warehouse a
 * movement can use, and moving the flag is one transaction that clears the old one
 * and sets the new one, so the index never sees two.
 *
 * A warehouse belongs to a branch of the same business (`branch` is the identity
 * module's; the composite key is hand-written in migration 0009).
 */
export const inventoryWarehouse = pgTable(
  'inventory_warehouse',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id').notNull(),
    /** The branch the warehouse belongs to (S17); the composite key is in the migration. */
    branchId: uuid('branch_id').notNull(),
    /** Trimmed; compared through `lower(name)` per branch. */
    name: text('name').notNull(),
    /** The warehouse a request that names none uses; exactly one per business (S17). */
    isDefault: boolean('is_default').notNull().default(false),
    /** A warehouse is deactivated and reactivated, never deleted (S17). */
    isActive: boolean('is_active').notNull().default(true),
    createdAt,
  },
  (table) => [
    /** Target of the composite keys of the balances, documents and layers (S6). */
    uniqueIndex('inventory_warehouse_business_id_id_unique').on(table.businessId, table.id),
    /** S17: one name per branch, ignoring case, also after deactivation. */
    uniqueIndex('inventory_warehouse_branch_name_lower_unique').on(
      table.businessId,
      table.branchId,
      sql`lower(${table.name})`,
    ),
    /** S17: one default warehouse per business. Partial, because a check cannot count. */
    uniqueIndex('inventory_warehouse_single_default_unique')
      .on(table.businessId)
      .where(sql`${table.isDefault}`),
    check(
      'inventory_warehouse_name_length_check',
      sql`char_length(${table.name}) between 1 and 80`,
    ),
    /** S17: the default is a warehouse a movement can use. */
    check(
      'inventory_warehouse_default_active_check',
      sql`not ${table.isDefault} or ${table.isActive}`,
    ),
    index('inventory_warehouse_business_idx').on(table.businessId),
    index('inventory_warehouse_branch_idx').on(table.businessId, table.branchId),
  ],
);

/**
 * The inventory settings of one business (S23): one row per business, and the row
 * that decides whether an exit beyond the available layers is accepted.
 *
 * `allow_negative_stock` is `false` by default, so a fresh business refuses to sell
 * stock it does not have; only the owner changes it, through
 * `manageInventorySettings`, and every change writes an audit row.
 */
export const inventorySettings = pgTable(
  'inventory_settings',
  {
    /** One row per business: the business *is* the key (S23). */
    businessId: uuid('business_id').primaryKey(),
    /** S23: an exit beyond the available stock is refused while this is false. */
    allowNegativeStock: boolean('allow_negative_stock').notNull().default(false),
    createdAt,
  },
);

/**
 * The cached stock of one (warehouse, product, variant) (S18).
 *
 * Quantity is in the base unit of the product, `numeric(18,4)` and exact. The row
 * is the **lock target** of every movement (S20): the unique index below is what
 * `SELECT … FOR UPDATE` reads, and the movement writes the new sum back under that
 * lock.
 *
 * There is **no non-negativity check** on purpose (S23): negative stock is a
 * business setting, and a check constraint cannot read the settings table. The use
 * case refuses an exit beyond the available stock under the lock unless the owner
 * allowed it; with the setting on, the balance may be negative and the kardex keeps
 * the uncovered part of the exit flagged (S23).
 */
export const inventoryStockBalance = pgTable(
  'inventory_stock_balance',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    productId: uuid('product_id').notNull(),
    /** `null` for a product without variants (S18). */
    variantId: uuid('variant_id'),
    /** Exact decimal, `numeric(18,4)`, in the base unit; may be negative (S23). */
    quantity: numeric('quantity', { precision: 18, scale: 4 }).notNull().default('0'),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    /** S18, S20: the stock key, and the row every movement locks. */
    uniqueIndex('inventory_stock_balance_key_unique').on(
      table.businessId,
      table.warehouseId,
      table.productId,
      sql`coalesce(${table.variantId}, ${sql.raw(`'${NO_VARIANT}'::uuid`)})`,
    ),
    /** S6: the warehouse belongs to the same business. */
    foreignKey({
      name: 'inventory_stock_balance_warehouse_fk',
      columns: [table.businessId, table.warehouseId],
      foreignColumns: [inventoryWarehouse.businessId, inventoryWarehouse.id],
    }).onDelete('restrict'),
    index('inventory_stock_balance_warehouse_idx').on(table.businessId, table.warehouseId),
    index('inventory_stock_balance_product_idx').on(table.businessId, table.productId),
  ],
);

/**
 * One posted stock document (S21): a receipt, an entrance or exit adjustment, an
 * issue or the reversal of one of them.
 *
 * A document is posted in one transaction, is **never edited** (the migration adds
 * the append-only triggers) and is never deleted: a mistake is corrected by a
 * `reversal` that names it in `reverses_document_id`. A document is reversed **at
 * most once** — the partial unique index on `(business_id, reverses_document_id)`
 * is what makes two concurrent reversals leave one winner — and a reversal is never
 * reversed, which the domain refuses and the API answers with its own message.
 *
 * `number` is sequential per business and type (the counter table below), so the
 * receipts of a business are 1, 2, 3, … whatever its issues are. `occurred_at` is
 * the instant the document was posted and it is the instant of its kardex rows and
 * of its outbox event.
 */
export const inventoryDocument = pgTable(
  'inventory_document',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id').notNull(),
    type: text('type').$type<InventoryDocumentType>().notNull(),
    /** Sequential per (business, type); the counter is locked before it is read (S21). */
    number: integer('number').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    /** Trimmed, up to 200 characters; `null` when the person wrote none (S21). */
    reason: text('reason'),
    /** The signed-in user that posted it; the foreign key is in the migration. */
    actorUserId: uuid('actor_user_id').notNull(),
    /** Instant it was posted; the instant of its kardex rows and event (S21, S22). */
    occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    /** `posted` is the only status: a document never carries a draft (S21). */
    status: text('status').$type<InventoryDocumentStatus>().notNull().default('posted'),
    /** The posted document this one reverses; `null` for every other document (S21). */
    reversesDocumentId: uuid('reverses_document_id'),
    createdAt,
  },
  (table) => [
    /** Target of the composite keys of its lines and of the kardex rows (S6). */
    uniqueIndex('inventory_document_business_id_id_unique').on(table.businessId, table.id),
    /** S21: one number per business and type; the database's own guarantee. */
    uniqueIndex('inventory_document_business_type_number_unique').on(
      table.businessId,
      table.type,
      table.number,
    ),
    /** S21: a document is reversed at most once. */
    uniqueIndex('inventory_document_reverses_unique')
      .on(table.businessId, table.reversesDocumentId)
      .where(sql`${table.reversesDocumentId} is not null`),
    /** S6: the warehouse belongs to the same business. */
    foreignKey({
      name: 'inventory_document_warehouse_fk',
      columns: [table.businessId, table.warehouseId],
      foreignColumns: [inventoryWarehouse.businessId, inventoryWarehouse.id],
    }).onDelete('restrict'),
    /** S21: a reversal names a document of the same business. */
    foreignKey({
      name: 'inventory_document_reverses_fk',
      columns: [table.businessId, table.reversesDocumentId],
      foreignColumns: [table.businessId, table.id],
    }).onDelete('restrict'),
    check(
      'inventory_document_type_check',
      sql`${table.type} in (${sql.raw(sqlLiteralList(INVENTORY_DOCUMENT_TYPES))})`,
    ),
    check(
      'inventory_document_status_check',
      sql`${table.status} in (${sql.raw(sqlLiteralList(INVENTORY_DOCUMENT_STATUSES))})`,
    ),
    check('inventory_document_number_positive_check', sql`${table.number} > 0`),
    check(
      'inventory_document_reason_length_check',
      sql`${table.reason} is null or char_length(${table.reason}) between 1 and 200`,
    ),
    /** The document list of a warehouse, newest first. */
    index('inventory_document_warehouse_occurred_idx').on(
      table.businessId,
      table.warehouseId,
      table.occurredAt,
      table.id,
    ),
  ],
);

/**
 * One line of a stock document (S21).
 *
 * Quantities are **always positive in storage**: the type of the document decides
 * the sign, so a line of an `issue` says how much leaves, not that the quantity is
 * negative. `unit_cost` and `currency` are both `null` or both set: a receipt says
 * what the stock it adds is worth, an exit lets the layers it consumes say it (S19),
 * and the check constraint refuses half of the pair.
 *
 * The same (product, variant) appears **once per document**: the unique index folds
 * a missing variant into a fixed uuid and refuses the duplicate, which the domain
 * already refuses with the Spanish message of the contract.
 */
export const inventoryDocumentLine = pgTable(
  'inventory_document_line',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id').notNull(),
    documentId: uuid('document_id').notNull(),
    /** 1-based position inside the document (S21). */
    lineNumber: integer('line_number').notNull(),
    productId: uuid('product_id').notNull(),
    /** `null` for a product without variants (S18); the composite key is in the migration. */
    variantId: uuid('variant_id'),
    /** Exact decimal greater than zero, in the base unit of the product (S21). */
    quantity: numeric('quantity', { precision: 18, scale: 4 }).notNull(),
    /** The cost a receipt puts into a layer; `null` for an exit (S19, S21). */
    unitCost: numeric('unit_cost', { precision: 24, scale: 8 }),
    /** One of the kernel currencies; `null` exactly when `unitCost` is (S19). */
    currency: text('currency'),
    createdAt,
  },
  (table) => [
    /** Target of the kardex key that names the line a row came from (S18). */
    uniqueIndex('inventory_document_line_business_document_number_unique').on(
      table.businessId,
      table.documentId,
      table.lineNumber,
    ),
    /** S21: the same stock key appears once per document. */
    uniqueIndex('inventory_document_line_key_unique').on(
      table.businessId,
      table.documentId,
      table.productId,
      sql`coalesce(${table.variantId}, ${sql.raw(`'${NO_VARIANT}'::uuid`)})`,
    ),
    /** S6: the document belongs to the same business. */
    foreignKey({
      name: 'inventory_document_line_document_fk',
      columns: [table.businessId, table.documentId],
      foreignColumns: [inventoryDocument.businessId, inventoryDocument.id],
    }).onDelete('restrict'),
    check('inventory_document_line_number_positive_check', sql`${table.lineNumber} > 0`),
    check('inventory_document_line_quantity_positive_check', sql`${table.quantity} > 0`),
    check(
      'inventory_document_line_unit_cost_check',
      sql`${table.unitCost} is null or ${table.unitCost} >= 0`,
    ),
    check(
      'inventory_document_line_currency_check',
      sql`${table.currency} is null or ${table.currency} in (${sql.raw(sqlLiteralList(SUPPORTED_CURRENCIES))})`,
    ),
    check(
      'inventory_document_line_cost_pair_check',
      sql`(${table.unitCost} is null) = (${table.currency} is null)`,
    ),
    index('inventory_document_line_product_idx').on(table.businessId, table.productId),
  ],
);

/**
 * One FIFO cost layer (S3, S19): what one receipt put into one stock key, with the
 * quantity still available.
 *
 * Every receipt creates a layer with its own unit cost and currency; an exit
 * consumes layers **oldest first** (`received_at`, then `id`) and writes one kardex
 * row per layer it consumed. A layer at zero stays for history and leaves the FIFO
 * index — the partial index below only holds what an exit can still consume.
 *
 * `quantity_remaining` is between zero and `quantity_received`, and `unit_cost` is
 * greater than or equal to zero; costs of different currencies are never added, so
 * each layer keeps its own.
 */
export const inventoryLayer = pgTable(
  'inventory_layer',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    productId: uuid('product_id').notNull(),
    variantId: uuid('variant_id'),
    /** Instant the layer was received; the FIFO order starts here (S19). */
    receivedAt: timestamp('received_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    /** The document that received it (S21). */
    documentId: uuid('document_id').notNull(),
    /** Exact decimal greater than zero. */
    quantityReceived: numeric('quantity_received', { precision: 18, scale: 4 }).notNull(),
    /** Exact decimal between zero and `quantityReceived`; zero keeps the row for history. */
    quantityRemaining: numeric('quantity_remaining', { precision: 18, scale: 4 }).notNull(),
    /** Exact decimal greater than or equal to zero, never a `number` (S19). */
    unitCost: numeric('unit_cost', { precision: 24, scale: 8 }).notNull(),
    /** One of the kernel currencies; a layer is never converted (S19). */
    currency: text('currency').notNull(),
    createdAt,
  },
  (table) => [
    /** Target of the kardex key that names the layer a row consumed (S18). */
    uniqueIndex('inventory_layer_business_id_id_unique').on(table.businessId, table.id),
    /** S6: the warehouse belongs to the same business. */
    foreignKey({
      name: 'inventory_layer_warehouse_fk',
      columns: [table.businessId, table.warehouseId],
      foreignColumns: [inventoryWarehouse.businessId, inventoryWarehouse.id],
    }).onDelete('restrict'),
    /** S6: the document that received the layer belongs to the same business. */
    foreignKey({
      name: 'inventory_layer_document_fk',
      columns: [table.businessId, table.documentId],
      foreignColumns: [inventoryDocument.businessId, inventoryDocument.id],
    }).onDelete('restrict'),
    check('inventory_layer_quantity_received_positive_check', sql`${table.quantityReceived} > 0`),
    check(
      'inventory_layer_quantity_remaining_check',
      sql`${table.quantityRemaining} >= 0 and ${table.quantityRemaining} <= ${table.quantityReceived}`,
    ),
    check('inventory_layer_unit_cost_check', sql`${table.unitCost} >= 0`),
    check(
      'inventory_layer_currency_check',
      sql`${table.currency} in (${sql.raw(sqlLiteralList(SUPPORTED_CURRENCIES))})`,
    ),
    /** S19: the FIFO order of one stock key, only over the layers with stock left. */
    index('inventory_layer_fifo_idx')
      .on(
        table.businessId,
        table.warehouseId,
        table.productId,
        sql`coalesce(${table.variantId}, ${sql.raw(`'${NO_VARIANT}'::uuid`)})`,
        table.receivedAt,
        table.id,
      )
      .where(sql`${table.quantityRemaining} > 0`),
    index('inventory_layer_document_idx').on(table.businessId, table.documentId),
  ],
);

/**
 * The kardex (S18): one row per movement of one stock key, and the source of truth
 * of the stock — the balance of a key is the sum of these rows.
 *
 * A row always names its **document and line** (both `NOT NULL` and both composite
 * keys), so a stock exit without a document is impossible in the database, and it
 * names the **layer** it consumed or received. `uncovered` marks the part of an exit
 * that no layer covered, when the owner allowed negative stock (S23): that row has
 * no layer, its signed quantity is negative and it is valued at the cost of the most
 * recent layer of the key (or zero when the key has none), so a later receipt can
 * reconcile it.
 *
 * Rows are **append-only**: the migration adds the triggers that reject `UPDATE`,
 * `DELETE` and `TRUNCATE`, and the application role has only `SELECT` and `INSERT`.
 */
export const inventoryKardex = pgTable(
  'inventory_kardex',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    productId: uuid('product_id').notNull(),
    variantId: uuid('variant_id'),
    /** S18: every movement comes from a document, and the key is in the migration. */
    documentId: uuid('document_id').notNull(),
    /** The line of that document (S21). */
    lineNumber: integer('line_number').notNull(),
    /** The layer consumed or received; `null` exactly when `uncovered` (S23). */
    layerId: uuid('layer_id'),
    /** S23: the part of an exit no layer covered. */
    uncovered: boolean('uncovered').notNull().default(false),
    /** Signed exact decimal: negative for an exit, positive for an entry (S18). */
    quantity: numeric('quantity', { precision: 18, scale: 4 }).notNull(),
    /** The cost of the layer, or the valuation of the uncovered part (S19, S23). */
    unitCost: numeric('unit_cost', { precision: 24, scale: 8 }).notNull(),
    currency: text('currency').notNull(),
    /** The user that posted the document (S18). */
    actorUserId: uuid('actor_user_id').notNull(),
    /** Instant of the movement; the kardex of a key is read oldest first (S18). */
    occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    /** S6: the warehouse belongs to the same business. */
    foreignKey({
      name: 'inventory_kardex_warehouse_fk',
      columns: [table.businessId, table.warehouseId],
      foreignColumns: [inventoryWarehouse.businessId, inventoryWarehouse.id],
    }).onDelete('restrict'),
    /** S18: the document of the movement belongs to the same business. */
    foreignKey({
      name: 'inventory_kardex_document_fk',
      columns: [table.businessId, table.documentId],
      foreignColumns: [inventoryDocument.businessId, inventoryDocument.id],
    }).onDelete('restrict'),
    /** S18, S21: the row names a line of that same document. */
    foreignKey({
      name: 'inventory_kardex_document_line_fk',
      columns: [table.businessId, table.documentId, table.lineNumber],
      foreignColumns: [
        inventoryDocumentLine.businessId,
        inventoryDocumentLine.documentId,
        inventoryDocumentLine.lineNumber,
      ],
    }).onDelete('restrict'),
    /** S19: the layer the row consumed or received. */
    foreignKey({
      name: 'inventory_kardex_layer_fk',
      columns: [table.businessId, table.layerId],
      foreignColumns: [inventoryLayer.businessId, inventoryLayer.id],
    }).onDelete('restrict'),
    check('inventory_kardex_line_number_positive_check', sql`${table.lineNumber} > 0`),
    check('inventory_kardex_quantity_check', sql`${table.quantity} <> 0`),
    check(
      'inventory_kardex_uncovered_check',
      sql`(${table.uncovered} and ${table.layerId} is null) or (not ${table.uncovered} and ${table.layerId} is not null)`,
    ),
    check(
      'inventory_kardex_currency_check',
      sql`${table.currency} in (${sql.raw(sqlLiteralList(SUPPORTED_CURRENCIES))})`,
    ),
    check('inventory_kardex_unit_cost_check', sql`${table.unitCost} >= 0`),
    /** S18: the kardex of one stock key, oldest first, with the id as tiebreak. */
    index('inventory_kardex_key_occurred_idx').on(
      table.businessId,
      table.warehouseId,
      table.productId,
      sql`coalesce(${table.variantId}, ${sql.raw(`'${NO_VARIANT}'::uuid`)})`,
      table.occurredAt,
      table.id,
    ),
    /** The movements of one document, so a posting can be reviewed as a whole. */
    index('inventory_kardex_document_idx').on(table.businessId, table.documentId),
    index('inventory_kardex_product_idx').on(table.businessId, table.productId),
  ],
);

/**
 * Every inventory change, with who, when and the old and new values (S22).
 *
 * The same shape as `catalog_audit_log`: append-only, written in the same
 * transaction as the change it describes, with the actor, the target kind and the
 * old and new values. `target_kind` names a warehouse or the settings row, so no
 * single foreign key can point at the target.
 */
export const inventoryAuditLog = pgTable(
  'inventory_audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id').notNull(),
    event: text('event').$type<InventoryAuditEvent>().notNull(),
    /** The signed-in user that made the change; the foreign key is in the migration. */
    actorUserId: uuid('actor_user_id').notNull(),
    targetKind: text('target_kind').notNull(),
    targetId: uuid('target_id').notNull(),
    /** Previous state, or `null` when the change created the target. */
    oldValues: jsonb('old_values').$type<Record<string, string | boolean | null>>(),
    /** New state; a quantity stays an exact decimal string. */
    newValues: jsonb('new_values').$type<Record<string, string | boolean | null>>(),
    occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    /** S22: a closed set of events, so a name nobody specified cannot be stored. */
    check(
      'inventory_audit_log_event_check',
      sql`${table.event} in (${sql.raw(sqlLiteralList(INVENTORY_AUDIT_EVENTS))})`,
    ),
    /** S22: a closed set of targets, matching the two kinds of the block. */
    check(
      'inventory_audit_log_target_kind_check',
      sql`${table.targetKind} in (${sql.raw(sqlLiteralList(INVENTORY_AUDIT_TARGET_KINDS))})`,
    ),
    /** A row always keeps something: a creation has new values, a change has both. */
    check(
      'inventory_audit_log_values_check',
      sql`${table.oldValues} is not null or ${table.newValues} is not null`,
    ),
    index('inventory_audit_log_business_occurred_idx').on(
      table.businessId,
      table.occurredAt,
      table.id,
    ),
    index('inventory_audit_log_target_idx').on(
      table.businessId,
      table.targetKind,
      table.targetId,
    ),
    index('inventory_audit_log_actor_idx').on(table.actorUserId),
  ],
);

/**
 * The last number of each document type of a business (S21).
 *
 * Posting a document locks the row of its `(business, type)` pair, adds one and
 * writes it back, so two concurrent receipts of a business get consecutive numbers
 * instead of both getting the same one. The unique index of `inventory_document` on
 * `(business_id, type, number)` is the database's own guarantee if a future writer
 * forgets the counter.
 */
export const inventoryDocumentCounter = pgTable(
  'inventory_document_counter',
  {
    businessId: uuid('business_id').notNull(),
    /** The document type the counter numbers (S21). */
    type: text('type').$type<InventoryDocumentType>().notNull(),
    /** The last number handed out for that pair; zero before the first document. */
    lastNumber: integer('last_number').notNull().default(0),
  },
  (table) => [
    primaryKey({
      name: 'inventory_document_counter_pk',
      columns: [table.businessId, table.type],
    }),
    check(
      'inventory_document_counter_type_check',
      sql`${table.type} in (${sql.raw(sqlLiteralList(INVENTORY_DOCUMENT_TYPES))})`,
    ),
    check('inventory_document_counter_last_number_check', sql`${table.lastNumber} >= 0`),
  ],
);
