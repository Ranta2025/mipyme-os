import pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type IntegrationDatabase,
  postgresErrorCode,
  startIntegrationDatabase,
} from '../testing/integration-database.test-support';

/**
 * Migration 0009 against a real PostgreSQL (S25).
 *
 * S25 asks for one migration with the tables of block I1, their `business_id` and
 * composite foreign keys, the append-only triggers and TRUNCATE guards of the
 * kardex and the trail, and the least-privilege grants of `mipyme_app`. The rules a
 * later use case must not be able to bypass are proven here, where only the database
 * answers: the single default warehouse, a default that is active, the name unique
 * per branch, one number per document and type, a document reversed at most once, a
 * kardex row that always names its document, the layer bounds, the append-only
 * guards and the grants.
 *
 * The file lives in `platform/database` for the same reason the identity and catalog
 * migration specs live with their module: it is about the versioned SQL, which this
 * platform owns, and the inventory module exposes no migration of its own.
 *
 * These proofs are written after the migration, not before: a migration is generated
 * from the schema and then reviewed by hand, so the failing statement is the review
 * tool here (the first draft of this file failed on the `references "public".`
 * qualification and on the order of the composite keys).
 */

let target: IntegrationDatabase | undefined;

afterEach(async () => {
  await target?.close();
  target = undefined;
});

async function migrated(): Promise<IntegrationDatabase> {
  const database = await startIntegrationDatabase();
  await database.migrate();
  return database;
}

function db(): IntegrationDatabase {
  if (target === undefined) {
    throw new Error('la base de integración no está levantada');
  }
  return target;
}

/** SQLSTATE of a statement; `undefined` means it succeeded. */
async function failureCode(statement: Promise<unknown>): Promise<string | undefined> {
  try {
    await statement;
    return undefined;
  } catch (error) {
    return postgresErrorCode(error);
  }
}

/**
 * Lets this schema hold a second business, for the cross-business proofs only.
 *
 * The identity block allows exactly one business per install
 * (`business_single_install_check` plus `business_single_install_unique`), so a
 * second one cannot exist in production. A composite key that reaches another
 * business is exactly the row that has to be impossible to insert, and a test that
 * cannot build the forbidden row cannot prove it is refused: the two guards are
 * removed for the length of one test, in this run's throwaway schema, which is
 * dropped in teardown. The same helper, for the same reason, as
 * `catalog-migrations.int.spec.ts`.
 */
async function allowSecondBusiness(): Promise<void> {
  await db().query('drop index business_single_install_unique');
  await db().query('alter table business drop constraint business_single_install_check');
}

interface Seed {
  readonly businessId: string;
  readonly branchId: string;
  readonly actorUserId: string;
  readonly unitId: string;
  readonly productId: string;
  readonly warehouseId: string;
  readonly documentId: string;
}

/** A business with a branch, an owner, a unit, a product, a warehouse and a receipt. */
async function seedBusiness(label = 'A'): Promise<Seed> {
  const business = await db().query<{ id: string }>(
    `insert into business (name) values ($1) returning id`,
    [`Bodega ${label}`],
  );
  const businessId = business.rows[0]?.id as string;
  const branch = await db().query<{ id: string }>(
    `insert into branch (business_id, name, is_main) values ($1, 'Centro', true) returning id`,
    [businessId],
  );
  const branchId = branch.rows[0]?.id as string;
  const user = await db().query<{ id: string }>(
    `insert into identity_user (business_id, full_name, username, password_hash, role)
     values ($1, 'Ana', 'ana-' || gen_random_uuid(), 'hash', 'owner') returning id`,
    [businessId],
  );
  const actorUserId = user.rows[0]?.id as string;
  const unit = await db().query<{ id: string }>(
    `insert into catalog_unit (business_id, name, symbol)
     values ($1, 'Unidad', 'u') returning id`,
    [businessId],
  );
  const unitId = unit.rows[0]?.id as string;
  const product = await db().query<{ id: string }>(
    `insert into catalog_product (business_id, sku, name, base_unit_id)
     values ($1, 'REF-' || gen_random_uuid(), 'Producto', $2) returning id`,
    [businessId, unitId],
  );
  const productId = product.rows[0]?.id as string;
  const warehouse = await db().query<{ id: string }>(
    `insert into inventory_warehouse (business_id, branch_id, name, is_default)
     values ($1, $2, 'Central', true) returning id`,
    [businessId, branchId],
  );
  const warehouseId = warehouse.rows[0]?.id as string;
  const documentId = await seedDocument({
    businessId,
    warehouseId,
    actorUserId,
    type: 'receipt',
    number: 1,
  });

  return {
    businessId,
    branchId,
    actorUserId,
    unitId,
    productId,
    warehouseId,
    documentId,
  };
}

/** One document of the business; a receipt unless the caller says otherwise. */
async function seedDocument(options: {
  readonly businessId: string;
  readonly warehouseId: string;
  readonly actorUserId: string;
  readonly type: string;
  readonly number: number;
  readonly reversesDocumentId?: string | null;
}): Promise<string> {
  const document = await db().query<{ id: string }>(
    `insert into inventory_document
       (business_id, type, number, warehouse_id, actor_user_id, reverses_document_id)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [
      options.businessId,
      options.type,
      options.number,
      options.warehouseId,
      options.actorUserId,
      options.reversesDocumentId ?? null,
    ],
  );

  return document.rows[0]?.id as string;
}

/** One line of a document; the cost pair travels together (unit test of the schema). */
async function seedLine(options: {
  readonly seed: Seed;
  readonly documentId?: string;
  readonly lineNumber?: number;
  readonly productId?: string;
  readonly quantity?: string;
  readonly unitCost?: string | null;
  readonly currency?: string | null;
  readonly variantId?: string | null;
}): Promise<number> {
  await db().query(
    `insert into inventory_document_line
       (business_id, document_id, line_number, product_id, variant_id, quantity, unit_cost, currency)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      options.seed.businessId,
      options.documentId ?? options.seed.documentId,
      options.lineNumber ?? 1,
      options.productId ?? options.seed.productId,
      options.variantId ?? null,
      options.quantity ?? '10',
      options.unitCost === undefined ? '5' : options.unitCost,
      options.currency === undefined ? 'CUP' : options.currency,
    ],
  );

  return options.lineNumber ?? 1;
}

/** One layer of the seed's stock key, received by the seed's receipt. */
async function seedLayer(options: {
  readonly seed: Seed;
  readonly quantityReceived?: string;
  readonly quantityRemaining?: string;
  readonly unitCost?: string;
  readonly currency?: string;
}): Promise<string> {
  const layer = await db().query<{ id: string }>(
    `insert into inventory_layer
       (business_id, warehouse_id, product_id, variant_id, received_at, document_id,
        quantity_received, quantity_remaining, unit_cost, currency)
     values ($1, $2, $3, null, now(), $4, $5, $6, $7, $8) returning id`,
    [
      options.seed.businessId,
      options.seed.warehouseId,
      options.seed.productId,
      options.seed.documentId,
      options.quantityReceived ?? '10',
      options.quantityRemaining ?? '10',
      options.unitCost ?? '5',
      options.currency ?? 'CUP',
    ],
  );

  return layer.rows[0]?.id as string;
}

/** One kardex row of the seed's stock key, named by the seed's document and line. */
async function seedKardex(options: {
  readonly seed: Seed;
  readonly documentId?: string;
  readonly lineNumber?: number;
  readonly layerId?: string | null;
  readonly uncovered?: boolean;
  readonly quantity?: string;
}): Promise<void> {
  await db().query(
    `insert into inventory_kardex
       (business_id, warehouse_id, product_id, variant_id, document_id, line_number,
        layer_id, uncovered, quantity, unit_cost, currency, actor_user_id)
     values ($1, $2, $3, null, $4, $5, $6, $7, $8, '5', 'CUP', $9)`,
    [
      options.seed.businessId,
      options.seed.warehouseId,
      options.seed.productId,
      options.documentId ?? options.seed.documentId,
      options.lineNumber ?? 1,
      options.layerId === undefined ? null : options.layerId,
      options.uncovered ?? false,
      options.quantity ?? '10',
      options.seed.actorUserId,
    ],
  );
}

describe('inventory migration 0009 (S25)', () => {
  it('adds the nine tables of block I1 and the shared outbox', async () => {
    target = await migrated();

    const inventory = await db().query<{ table_name: string }>(
      `select table_name from information_schema.tables
        where table_schema = $1 and table_name like 'inventory_%' order by table_name`,
      [db().schema],
    );
    expect(inventory.rows.map((row) => row.table_name)).toEqual([
      'inventory_audit_log',
      'inventory_document',
      'inventory_document_counter',
      'inventory_document_line',
      'inventory_kardex',
      'inventory_layer',
      'inventory_settings',
      'inventory_stock_balance',
      'inventory_warehouse',
    ]);

    // S22: the outbox is shared, so it lives outside the module prefix.
    const outbox = await db().query<{ total: number }>(
      `select count(*)::int as total from information_schema.tables
        where table_schema = $1 and table_name = 'outbox_event'`,
      [db().schema],
    );
    expect(outbox.rows[0]?.total).toBe(1);

    // S18, S21: the document of a kardex row is not nullable, so an exit without a
    // document cannot be stored.
    const kardex = await db().query<{ is_nullable: string }>(
      `select is_nullable from information_schema.columns
        where table_schema = $1 and table_name = 'inventory_kardex' and column_name = 'document_id'`,
      [db().schema],
    );
    expect(kardex.rows[0]?.is_nullable).toBe('NO');
  });

  it('keeps exactly one default warehouse per business and moves it in one transaction (S17)', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');
    const second = await db().query<{ id: string }>(
      `insert into inventory_warehouse (business_id, branch_id, name)
       values ($1, $2, 'Sucursal') returning id`,
      [seed.businessId, seed.branchId],
    );
    const secondId = second.rows[0]?.id as string;

    // `23505`: the partial unique index, not the use case, is the last guard.
    expect(
      await failureCode(
        db().query(`update inventory_warehouse set is_default = true where id = $1`, [secondId]),
      ),
    ).toBe('23505');

    // Moving the flag is one transaction that clears the old one and sets the new
    // one, which is what S17 asks the use case to do.
    const client = new pg.Client({ connectionString: db().ownerDatabaseUrl });
    await client.connect();
    try {
      await client.query('begin');
      await client.query(`update inventory_warehouse set is_default = false where business_id = $1`, [
        seed.businessId,
      ]);
      await client.query(`update inventory_warehouse set is_default = true where id = $1`, [
        secondId,
      ]);
      await client.query('commit');
    } finally {
      await client.end();
    }

    const defaults = await db().query<{ name: string }>(
      `select name from inventory_warehouse where business_id = $1 and is_default`,
      [seed.businessId],
    );
    expect(defaults.rows.map((row) => row.name)).toEqual(['Sucursal']);
  });

  it('refuses a default warehouse that is not active (S17)', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');

    // `23514`: the check of S17, so the default can always be used.
    expect(
      await failureCode(
        db().query(
          `insert into inventory_warehouse (business_id, branch_id, name, is_default, is_active)
           values ($1, $2, 'Central', true, false)`,
          [seed.businessId, seed.branchId],
        ),
      ),
    ).toBe('23514');
  });

  it('keeps the warehouse name unique per branch, ignoring case (S17)', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');
    const other = await db().query<{ id: string }>(
      `insert into branch (business_id, name) values ($1, 'Sucursal') returning id`,
      [seed.businessId],
    );
    const otherBranchId = other.rows[0]?.id as string;

    // `23505`: 'central' repeats 'Central' in the same branch, whatever the case.
    expect(
      await failureCode(
        db().query(
          `insert into inventory_warehouse (business_id, branch_id, name)
           values ($1, $2, 'central')`,
          [seed.businessId, seed.branchId],
        ),
      ),
    ).toBe('23505');

    // The same name in another branch of the same business is another warehouse.
    await expect(
      db().query(
        `insert into inventory_warehouse (business_id, branch_id, name)
         values ($1, $2, 'Central')`,
        [seed.businessId, otherBranchId],
      ),
    ).resolves.toBeDefined();
  });

  it('numbers each document once per business and type (S21)', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');

    // The seed already has receipt number 1.
    expect(
      await failureCode(
        seedDocument({ ...seed, type: 'receipt', number: 1 }),
      ),
    ).toBe('23505');
    // The same number of another type is the next counter of that type.
    await expect(seedDocument({ ...seed, type: 'issue', number: 1 })).resolves.toEqual(
      expect.any(String),
    );
    await expect(seedDocument({ ...seed, type: 'receipt', number: 2 })).resolves.toEqual(
      expect.any(String),
    );
  });

  it('reverses a document at most once, and a reversal names its document (S21)', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');

    const reversalId = await seedDocument({
      ...seed,
      type: 'reversal',
      number: 1,
      reversesDocumentId: seed.documentId,
    });
    expect(reversalId).toEqual(expect.any(String));

    // `23505`: the partial unique index on (business, reverses_document_id).
    expect(
      await failureCode(
        seedDocument({
          ...seed,
          type: 'reversal',
          number: 2,
          reversesDocumentId: seed.documentId,
        }),
      ),
    ).toBe('23505');
  });

  it('requires a document for every kardex row (S18)', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');
    await seedLine({ seed });
    const layerId = await seedLayer({ seed });

    // `23502`: the column itself refuses a missing document.
    expect(
      await failureCode(
        db().query(
          `insert into inventory_kardex
             (business_id, warehouse_id, product_id, line_number, quantity, unit_cost, currency,
              actor_user_id)
           values ($1, $2, $3, 1, '1', '5', 'CUP', $4)`,
          [seed.businessId, seed.warehouseId, seed.productId, seed.actorUserId],
        ),
      ),
    ).toBe('23502');

    // `23503`: and a document of another business cannot be named.
    await allowSecondBusiness();
    const foreign = await seedBusiness('B');
    expect(
      await failureCode(
        db().query(
          `insert into inventory_kardex
             (business_id, warehouse_id, product_id, document_id, line_number, layer_id, quantity,
              unit_cost, currency, actor_user_id)
           values ($1, $2, $3, $4, 1, $5, '1', '5', 'CUP', $6)`,
          [
            seed.businessId,
            seed.warehouseId,
            seed.productId,
            foreign.documentId,
            layerId,
            seed.actorUserId,
          ],
        ),
      ),
    ).toBe('23503');
  });

  it('refuses a kardex row whose layer and uncovered flag disagree (S23)', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');
    await seedLine({ seed });
    const layerId = await seedLayer({ seed });

    // A covered row names its layer; an uncovered one has none.
    await expect(seedKardex({ seed, layerId })).resolves.toBeUndefined();
    await expect(seedKardex({ seed, uncovered: true, quantity: '-1' })).resolves.toBeUndefined();
    expect(
      await failureCode(seedKardex({ seed, layerId: null, uncovered: false })),
    ).toBe('23514');
    expect(
      await failureCode(seedKardex({ seed, layerId, uncovered: true })),
    ).toBe('23514');
  });

  it('refuses a kardex row with a zero quantity or from another document line (S18)', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');
    await seedLine({ seed });
    const layerId = await seedLayer({ seed });
    const otherDocument = await seedDocument({ ...seed, type: 'receipt', number: 2 });

    expect(await failureCode(seedKardex({ seed, layerId, quantity: '0' }))).toBe('23514');

    // The line the row names belongs to the document it names: `23503`.
    expect(
      await failureCode(
        seedKardex({ seed, layerId, documentId: otherDocument, lineNumber: 1 }),
      ),
    ).toBe('23503');
  });

  it('keeps a layer between zero and what it received (S19)', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');
    await seedLine({ seed });

    await expect(seedLayer({ seed })).resolves.toEqual(expect.any(String));
    // `23514`: a remainder above what was received, or below zero, is not stock.
    expect(
      await failureCode(seedLayer({ seed, quantityReceived: '5', quantityRemaining: '6' })),
    ).toBe('23514');
    expect(
      await failureCode(seedLayer({ seed, quantityReceived: '5', quantityRemaining: '-1' })),
    ).toBe('23514');
    expect(
      await failureCode(seedLayer({ seed, quantityReceived: '0', quantityRemaining: '0' })),
    ).toBe('23514');
    expect(
      await failureCode(seedLayer({ seed, quantityReceived: '5', quantityRemaining: '5', unitCost: '-1' })),
    ).toBe('23514');
  });

  it('keeps one balance row per stock key, and lets the balance go negative (S18, S23)', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');

    await db().query(
      `insert into inventory_stock_balance (business_id, warehouse_id, product_id, quantity)
       values ($1, $2, $3, '-3')`,
      [seed.businessId, seed.warehouseId, seed.productId],
    );
    // S23: the setting decides, so the column has no non-negativity check; the
    // negative balance is what an uncovered exit leaves behind.
    const balance = await db().query<{ quantity: string }>(
      `select quantity from inventory_stock_balance where business_id = $1`,
      [seed.businessId],
    );
    expect(balance.rows[0]?.quantity).toBe('-3.0000');

    // `23505`: one row per (warehouse, product, variant), the lock target of S20.
    expect(
      await failureCode(
        db().query(
          `insert into inventory_stock_balance (business_id, warehouse_id, product_id)
           values ($1, $2, $3)`,
          [seed.businessId, seed.warehouseId, seed.productId],
        ),
      ),
    ).toBe('23505');
  });

  it('keeps a line of a document once per stock key and its cost pair together (S21)', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');

    // A second product, so the cost-pair checks below are not shadowed by the
    // duplicate key of the line above.
    const other = await db().query<{ id: string }>(
      `insert into catalog_product (business_id, sku, name, base_unit_id)
       values ($1, 'REF-OTRO', 'Otro', $2) returning id`,
      [seed.businessId, seed.unitId],
    );
    const otherProductId = other.rows[0]?.id as string;

    await expect(seedLine({ seed })).resolves.toBe(1);
    // `23505`: the same product and variant twice in one document.
    expect(await failureCode(seedLine({ seed, lineNumber: 2 }))).toBe('23505');
    // `23514`: half of the cost pair is a line a layer could not be built from.
    expect(
      await failureCode(
        seedLine({ seed, lineNumber: 3, productId: otherProductId, unitCost: '5', currency: null }),
      ),
    ).toBe('23514');
    expect(
      await failureCode(
        seedLine({ seed, lineNumber: 4, productId: otherProductId, unitCost: null, currency: 'CUP' }),
      ),
    ).toBe('23514');
  });

  it('keeps every inventory row inside one business (S6, S17, S21)', async () => {
    target = await migrated();
    await allowSecondBusiness();
    const first = await seedBusiness('A');
    const second = await seedBusiness('B');

    // `23503`: the composite keys, not the use case, keep the business.
    expect(
      await failureCode(
        db().query(
          `insert into inventory_warehouse (business_id, branch_id, name)
           values ($1, $2, 'Prestada')`,
          [first.businessId, second.branchId],
        ),
      ),
    ).toBe('23503');
    expect(
      await failureCode(
        db().query(
          `insert into inventory_document
             (business_id, type, number, warehouse_id, actor_user_id)
           values ($1, 'receipt', 9, $2, $3)`,
          [first.businessId, second.warehouseId, first.actorUserId],
        ),
      ),
    ).toBe('23503');
    expect(
      await failureCode(
        db().query(
          `insert into inventory_stock_balance (business_id, warehouse_id, product_id)
           values ($1, $2, $3)`,
          [first.businessId, first.warehouseId, second.productId],
        ),
      ),
    ).toBe('23503');
  });

  it('refuses to rewrite or empty the append-only tables, even for the owner (S18, S21, S22)', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');
    await seedLine({ seed });
    const layerId = await seedLayer({ seed });
    await seedKardex({ seed, layerId });
    await db().query(
      `insert into inventory_audit_log
         (business_id, event, actor_user_id, target_kind, target_id, new_values)
       values ($1, 'warehouse_created', $2, 'warehouse', $3, '{"name":"Central"}')`,
      [seed.businessId, seed.actorUserId, seed.warehouseId],
    );

    for (const table of [
      'inventory_document',
      'inventory_document_line',
      'inventory_kardex',
      'inventory_audit_log',
    ]) {
      await expect(
        db().query(`update "${db().schema}".${table} set business_id = business_id`),
        table,
      ).rejects.toThrow(/append-only/i);
      await expect(db().query(`delete from "${db().schema}".${table}`), table).rejects.toThrow(
        /append-only/i,
      );
      // `cascade`, because PostgreSQL refuses a plain TRUNCATE of a table another
      // one references before any trigger runs; with it, the guard of each table
      // the statement would empty fires and the whole command aborts.
      await expect(
        db().query(`truncate table "${db().schema}".${table} cascade`),
        table,
      ).rejects.toThrow(/TRUNCATE is not allowed/i);
    }

    // The rows are still there: the guards abort the statement, not the row.
    const remaining = await db().query<{ kardex: number; audit: number }>(
      `select (select count(*)::int from inventory_kardex) as kardex,
              (select count(*)::int from inventory_audit_log) as audit`,
    );
    expect(remaining.rows[0]).toEqual({ kardex: 1, audit: 1 });
  });

  it('keeps the inventory trail inside its closed sets (S22)', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');

    const insert = (event: string, targetKind: string): Promise<unknown> =>
      db().query(
        `insert into inventory_audit_log
           (business_id, event, actor_user_id, target_kind, target_id, new_values)
         values ($1, $2, $3, $4, gen_random_uuid(), '{"name":"Central"}')`,
        [seed.businessId, event, seed.actorUserId, targetKind],
      );

    for (const [event, kind] of [
      ['warehouse_created', 'warehouse'],
      ['warehouse_renamed', 'warehouse'],
      ['warehouse_default_changed', 'warehouse'],
      ['warehouse_deactivated', 'warehouse'],
      ['warehouse_reactivated', 'warehouse'],
      ['negative_stock_enabled', 'inventory_settings'],
      ['negative_stock_disabled', 'inventory_settings'],
    ] as const) {
      await expect(insert(event, kind), event).resolves.toBeDefined();
    }

    expect(await failureCode(insert('warehouse_deleted', 'warehouse'))).toBe('23514');
    expect(await failureCode(insert('warehouse_created', 'branch'))).toBe('23514');
    // A row always keeps something: neither old nor new values is not an event.
    expect(
      await failureCode(
        db().query(
          `insert into inventory_audit_log
             (business_id, event, actor_user_id, target_kind, target_id)
           values ($1, 'warehouse_created', $2, 'warehouse', gen_random_uuid())`,
          [seed.businessId, seed.actorUserId],
        ),
      ),
    ).toBe('23514');
  });

  it('holds the settings of one business in one row (S23)', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');

    // The default is off: a fresh business does not sell stock it does not have.
    const settings = await db().query<{ allow_negative_stock: boolean }>(
      `insert into inventory_settings (business_id) values ($1) returning allow_negative_stock`,
      [seed.businessId],
    );
    expect(settings.rows[0]?.allow_negative_stock).toBe(false);

    expect(
      await failureCode(
        db().query(`insert into inventory_settings (business_id) values ($1)`, [seed.businessId]),
      ),
    ).toBe('23505');
  });

  it('publishes an outbox event once and only lets published_at change afterwards (S22)', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');

    const event = await db().query<{ id: string }>(
      `insert into outbox_event (business_id, type, payload)
       values ($1, 'inventory_document_posted', $2::jsonb) returning id`,
      [seed.businessId, JSON.stringify({ documentId: seed.documentId })],
    );
    const eventId = event.rows[0]?.id as string;
    expect(
      await failureCode(
        db().query(
          `insert into outbox_event (business_id, type, payload)
           values ($1, 'inventory_document_voided', '{}'::jsonb)`,
          [seed.businessId],
        ),
      ),
    ).toBe('23514');

    await expect(
      db().query(`update outbox_event set published_at = now() where id = $1`, [eventId]),
    ).resolves.toBeDefined();
    await expect(
      db().query(`update outbox_event set payload = '{"documentId":"otro"}'::jsonb where id = $1`, [
        eventId,
      ]),
    ).rejects.toThrow(/published_at/i);
  });

  it('lets mipyme_app append and read the append-only tables, and never update or delete (S25)', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');
    await seedLine({ seed });
    const layerId = await seedLayer({ seed });
    const schema = db().schema;

    const client = new pg.Client({ connectionString: db().databaseUrl });
    await client.connect();
    try {
      // The inserts prove the grants: a posting writes all four tables.
      await client.query(
        `insert into "${schema}".inventory_kardex
           (business_id, warehouse_id, product_id, document_id, line_number, layer_id, quantity,
            unit_cost, currency, actor_user_id)
         values ($1, $2, $3, $4, 1, $5, '10', '5', 'CUP', $6)`,
        [seed.businessId, seed.warehouseId, seed.productId, seed.documentId, layerId, seed.actorUserId],
      );
      await client.query(
        `insert into "${schema}".inventory_audit_log
           (business_id, event, actor_user_id, target_kind, target_id, new_values)
         values ($1, 'warehouse_created', $2, 'warehouse', $3, '{"name":"Central"}')`,
        [seed.businessId, seed.actorUserId, seed.warehouseId],
      );
      // The balance and the warehouse are read and written by the use cases.
      await client.query(
        `update "${schema}".inventory_warehouse set name = name where business_id = $1`,
        [seed.businessId],
      );
      await client.query(
        `insert into "${schema}".inventory_stock_balance
           (business_id, warehouse_id, product_id, quantity)
         values ($1, $2, $3, '10')`,
        [seed.businessId, seed.warehouseId, seed.productId],
      );
      // The outbox: insert, and mark as published.
      await client.query(
        `insert into "${schema}".outbox_event (business_id, type, payload)
         values ($1, 'inventory_document_posted', '{}'::jsonb)`,
        [seed.businessId],
      );
      await client.query(`update "${schema}".outbox_event set published_at = now()`);
      // The counter is locked and incremented by a posting.
      await client.query(
        `insert into "${schema}".inventory_document_counter (business_id, type, last_number)
         values ($1, 'receipt', 1)`,
        [seed.businessId],
      );
      await client.query(
        `update "${schema}".inventory_document_counter set last_number = 2 where business_id = $1`,
        [seed.businessId],
      );

      // No grant, so the failure is the privilege check, not the trigger.
      for (const table of [
        'inventory_document',
        'inventory_document_line',
        'inventory_kardex',
        'inventory_audit_log',
      ]) {
        expect(
          await failureCode(client.query(`update "${schema}".${table} set business_id = business_id`)),
          table,
        ).toBe('42501');
      }
      // The outbox carries `UPDATE` for `published_at` alone, and the trigger of
      // S22 refuses a statement that rewrites the event itself.
      await expect(
        client.query(`update "${schema}".outbox_event set payload = '{"documentId":"otro"}'::jsonb`),
      ).rejects.toThrow(/published_at/i);
      for (const table of [
        'inventory_document',
        'inventory_document_line',
        'inventory_kardex',
        'inventory_audit_log',
        'inventory_stock_balance',
        'inventory_layer',
        'inventory_warehouse',
        'inventory_settings',
        'inventory_document_counter',
        'outbox_event',
      ]) {
        expect(
          await failureCode(client.query(`delete from "${schema}".${table}`)),
          table,
        ).toBe('42501');
        expect(
          await failureCode(client.query(`truncate table "${schema}".${table}`)),
          table,
        ).toBe('42501');
      }
    } finally {
      await client.end();
    }
  });

  it('refuses a warehouse whose business does not exist, and its branch of another business (S6)', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');

    // `23503`: the business has to exist; the row cannot float outside the install.
    expect(
      await failureCode(
        db().query(
          `insert into inventory_warehouse (business_id, branch_id, name)
           values (gen_random_uuid(), $1, 'Huérfano')`,
          [seed.branchId],
        ),
      ),
    ).toBe('23503');
    expect(
      await failureCode(
        db().query(
          `insert into inventory_settings (business_id) values (gen_random_uuid())`,
        ),
      ),
    ).toBe('23503');
    expect(
      await failureCode(
        db().query(`insert into outbox_event (business_id, type, payload) values (gen_random_uuid(), 'inventory_document_posted', '{}'::jsonb)`),
      ),
    ).toBe('23503');
  });
});
