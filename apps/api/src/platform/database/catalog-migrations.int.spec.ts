import pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type IntegrationDatabase,
  postgresErrorCode,
  startIntegrationDatabase,
} from '../testing/integration-database.test-support';

/**
 * Migration 0007 against a real PostgreSQL (S14, S29-S34).
 *
 * S34 asks for one migration that extends the product kind and the audit event
 * checks and adds the two tables of block C2 with `business_id` and composite
 * foreign keys. The rules a later use case must not be able to bypass — the SKU
 * namespace shared by products and variants, the shape of the attribute map, the
 * pair that appears once per combo — are proven here, where only the database
 * answers, and not through the API: T11's suite proves the messages.
 *
 * The file lives in `platform/database` for the same reason the identity
 * migrations spec lives with its module: it is about the versioned SQL, which
 * this platform owns, and the catalog module exposes no migration of its own.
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

interface Seed {
  readonly businessId: string;
  readonly unitId: string;
}

/**
 * Lets this schema hold a second business, for the cross-business proofs only.
 *
 * The identity block allows exactly one business per install
 * (`business_single_install_check` plus `business_single_install_unique`), so a
 * second one cannot exist in production. A composite key that reaches another
 * business is exactly the row that has to be impossible to insert, and a test
 * that cannot build the forbidden row cannot prove it is refused: the two guards
 * are removed for the length of one test, in this run's throwaway schema, which
 * is dropped in teardown.
 */
async function allowSecondBusiness(): Promise<void> {
  await db().query('drop index business_single_install_unique');
  await db().query('alter table business drop constraint business_single_install_check');
}

/** A business with its unit, so a product can be created in it. */
async function seedBusiness(label: string): Promise<Seed> {
  const business = await db().query<{ id: string }>(
    `insert into business (name) values ($1) returning id`,
    [`Bodega ${label}`],
  );
  const businessId = business.rows[0]?.id as string;
  const unit = await db().query<{ id: string }>(
    `insert into catalog_unit (business_id, name, symbol) values ($1, 'Unidad', 'u') returning id`,
    [businessId],
  );

  return { businessId, unitId: unit.rows[0]?.id as string };
}

async function seedProduct(
  seed: Seed,
  sku: string,
  type: 'stockable' | 'service' | 'combo' = 'stockable',
): Promise<string> {
  const product = await db().query<{ id: string }>(
    `insert into catalog_product (business_id, sku, name, base_unit_id, type)
     values ($1, $2, $3, $4, $5) returning id`,
    [seed.businessId, sku, `Producto ${sku}`, seed.unitId, type],
  );

  return product.rows[0]?.id as string;
}

/** One variant of a product, with the canonical key the domain would compute. */
async function seedVariant(options: {
  readonly seed: Seed;
  readonly productId: string;
  readonly sku: string;
  readonly attributes?: string;
  readonly attributesKey?: string;
}): Promise<string> {
  const variant = await db().query<{ id: string }>(
    `insert into catalog_variant
       (business_id, product_id, sku, name, attributes, attributes_key)
     values ($1, $2, $3, $4, $5::jsonb, $6) returning id`,
    [
      options.seed.businessId,
      options.productId,
      options.sku,
      `Variante ${options.sku}`,
      options.attributes ?? '{"Talla":"M"}',
      options.attributesKey ?? '[["talla","m"]]',
    ],
  );

  return variant.rows[0]?.id as string;
}

describe('catalog migration 0007 (S34)', () => {
  it('adds the two tables of block C2 and the nullable variant of a barcode', async () => {
    target = await migrated();

    const tables = await db().query<{ table_name: string }>(
      `select table_name from information_schema.tables
        where table_schema = $1 and table_name like 'catalog_%' order by table_name`,
      [db().schema],
    );
    expect(tables.rows.map((row) => row.table_name)).toEqual([
      'catalog_audit_log',
      'catalog_barcode',
      'catalog_category',
      'catalog_combo_component',
      'catalog_price',
      'catalog_price_list',
      'catalog_product',
      'catalog_unit',
      'catalog_unit_conversion',
      'catalog_variant',
    ]);

    // S31: the barcode names a variant or nothing, so the column is nullable.
    const column = await db().query<{ is_nullable: string; data_type: string }>(
      `select is_nullable, data_type from information_schema.columns
        where table_schema = $1 and table_name = 'catalog_barcode' and column_name = 'variant_id'`,
      [db().schema],
    );
    expect(column.rows).toEqual([{ is_nullable: 'YES', data_type: 'uuid' }]);
  });

  it('accepts the three product kinds of S14 and refuses any other', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');

    for (const type of ['stockable', 'service', 'combo'] as const) {
      await expect(seedProduct(seed, `SKU-${type}`, type)).resolves.toEqual(expect.any(String));
    }

    // `23514`: the check constraint, not the application, is the last guard.
    expect(
      await failureCode(
        db().query(
          `insert into catalog_product (business_id, sku, name, base_unit_id, type)
           values ($1, 'SKU-variant', 'Producto', $2, 'variant')`,
          [seed.businessId, seed.unitId],
        ),
      ),
    ).toBe('23514');
  });

  it('keeps the audit trail of C2 inside its closed sets (S33)', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');
    const user = await db().query<{ id: string }>(
      `insert into identity_user (business_id, full_name, username, password_hash, role)
       values ($1, 'Ana', 'ana', 'hash', 'owner') returning id`,
      [seed.businessId],
    );
    const actorUserId = user.rows[0]?.id as string;

    const insert = (event: string, targetKind: string): Promise<unknown> =>
      db().query(
        `insert into catalog_audit_log
           (business_id, event, actor_user_id, target_kind, target_id, new_values)
         values ($1, $2, $3, $4, gen_random_uuid(), '{"sku":"REF-001"}')`,
        [seed.businessId, event, actorUserId, targetKind],
      );

    for (const [event, kind] of [
      ['variant_created', 'variant'],
      ['variant_updated', 'variant'],
      ['variant_deactivated', 'variant'],
      ['variant_reactivated', 'variant'],
      ['combo_components_replaced', 'combo'],
    ] as const) {
      await expect(insert(event, kind), event).resolves.toBeDefined();
    }

    expect(await failureCode(insert('variant_deleted', 'variant'))).toBe('23514');
    expect(await failureCode(insert('variant_created', 'service'))).toBe('23514');
  });
});

describe('the SKU namespace of products and variants (S30)', () => {
  it('refuses a variant SKU that repeats a product SKU of the same business', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');
    const productId = await seedProduct(seed, 'REF-001');

    // S30: one namespace for both, ignoring case, whatever the case of each.
    expect(
      await failureCode(seedVariant({ seed, productId, sku: 'ref-001', attributesKey: '[["a","1"]]' })),
    ).toBe('23505');
  });

  it('refuses a product SKU that repeats a variant SKU, in the other direction too', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');
    const productId = await seedProduct(seed, 'REF-002');
    await seedVariant({ seed, productId, sku: 'VAR-001' });

    // Guarding only the variant side would leave this door open.
    expect(
      await failureCode(
        db().query(
          `insert into catalog_product (business_id, sku, name, base_unit_id)
           values ($1, 'var-001', 'Producto', $2)`,
          [seed.businessId, seed.unitId],
        ),
      ),
    ).toBe('23505');
  });

  it('keeps the namespace per business and per table', async () => {
    target = await migrated();
    await allowSecondBusiness();
    const first = await seedBusiness('A');
    const second = await seedBusiness('B');
    const productId = await seedProduct(first, 'REF-001');

    await expect(seedVariant({ seed: first, productId, sku: 'VAR-001' })).resolves.toEqual(
      expect.any(String),
    );
    // Another business has its own namespace.
    await expect(seedProduct(second, 'VAR-001')).resolves.toEqual(expect.any(String));
  });
});

describe('the attribute combination of a variant (S30)', () => {
  it('is unique per product, and only per product', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');
    const first = await seedProduct(seed, 'REF-001');
    const second = await seedProduct(seed, 'REF-002');
    await seedVariant({ seed, productId: first, sku: 'VAR-001' });

    // The same combination on the same product is the 409 of the contract.
    expect(
      await failureCode(seedVariant({ seed, productId: first, sku: 'VAR-002' })),
    ).toBe('23505');
    // Another product has its own combinations.
    await expect(seedVariant({ seed, productId: second, sku: 'VAR-003' })).resolves.toEqual(
      expect.any(String),
    );
  });

  it('must be an object with 1 to 5 keys', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');
    const productId = await seedProduct(seed, 'REF-001');

    const withAttributes = (attributes: string, key: string): Promise<unknown> =>
      db().query(
        `insert into catalog_variant (business_id, product_id, sku, name, attributes, attributes_key)
         values ($1, $2, $3, 'Variante', $4::jsonb, $5)`,
        [seed.businessId, productId, `VAR-${key.length}-${attributes.length}`, attributes, key],
      );

    for (const [attributes, key] of [
      ['{}', 'empty'],
      ['[]', 'array'],
      ['"Talla"', 'text'],
      ['{"a":"1","b":"2","c":"3","d":"4","e":"5","f":"6"}', 'six'],
    ] as const) {
      expect(await failureCode(withAttributes(attributes, key)), attributes).toBe('23514');
    }

    await expect(withAttributes('{"Talla":"M"}', 'one')).resolves.toBeDefined();
    await expect(
      withAttributes('{"a":"1","b":"2","c":"3","d":"4","e":"5"}', 'five'),
    ).resolves.toBeDefined();
  });
});

describe('the components of a combo (S32)', () => {
  it('needs a positive quantity and cannot contain the combo itself', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');
    const comboId = await seedProduct(seed, 'COMBO-1', 'combo');
    const componentId = await seedProduct(seed, 'REF-001');

    const insert = (options: {
      readonly combo?: string;
      readonly component?: string;
      readonly variant?: string | null;
      readonly quantity?: string;
    }): Promise<unknown> =>
      db().query(
        `insert into catalog_combo_component
           (business_id, combo_product_id, component_product_id, component_variant_id, quantity, position)
         values ($1, $2, $3, $4, $5, 0)`,
        [
          seed.businessId,
          options.combo ?? comboId,
          options.component ?? componentId,
          options.variant ?? null,
          options.quantity ?? '1',
        ],
      );

    await expect(insert({})).resolves.toBeDefined();
    expect(await failureCode(insert({ quantity: '0' }))).toBe('23514');
    expect(await failureCode(insert({ quantity: '-1' }))).toBe('23514');
    expect(await failureCode(insert({ component: comboId }))).toBe('23514');
  });

  it('holds each product and variant pair once', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');
    const comboId = await seedProduct(seed, 'COMBO-1', 'combo');
    const withVariants = await seedProduct(seed, 'REF-001');
    const variantId = await seedVariant({ seed, productId: withVariants, sku: 'VAR-001' });
    const plain = await seedProduct(seed, 'REF-002');

    const insert = (component: string, variant: string | null): Promise<unknown> =>
      db().query(
        `insert into catalog_combo_component
           (business_id, combo_product_id, component_product_id, component_variant_id, quantity, position)
         values ($1, $2, $3, $4, '1', 0)`,
        [seed.businessId, comboId, component, variant],
      );

    await expect(insert(plain, null)).resolves.toBeDefined();
    // `null` is folded into a fixed uuid by the index, otherwise two components
    // without a variant would both fit.
    expect(await failureCode(insert(plain, null))).toBe('23505');
    await expect(insert(withVariants, variantId)).resolves.toBeDefined();
    expect(await failureCode(insert(withVariants, variantId))).toBe('23505');
  });

  it('keeps the component and its variant inside the business', async () => {
    target = await migrated();
    await allowSecondBusiness();
    const first = await seedBusiness('A');
    const second = await seedBusiness('B');
    const comboId = await seedProduct(first, 'COMBO-1', 'combo');
    const foreignProduct = await seedProduct(second, 'REF-001');
    const foreignVariant = await seedVariant({
      seed: second,
      productId: foreignProduct,
      sku: 'VAR-001',
    });

    // `23503`: the composite keys of S6, not the application, keep the business.
    expect(
      await failureCode(
        db().query(
          `insert into catalog_combo_component
             (business_id, combo_product_id, component_product_id, quantity, position)
           values ($1, $2, $3, '1', 0)`,
          [first.businessId, comboId, foreignProduct],
        ),
      ),
    ).toBe('23503');
    expect(
      await failureCode(
        db().query(
          `insert into catalog_combo_component
             (business_id, combo_product_id, component_product_id, component_variant_id, quantity, position)
           values ($1, $2, $3, $4, '1', 0)`,
          [first.businessId, comboId, foreignProduct, foreignVariant],
        ),
      ),
    ).toBe('23503');
  });
});

describe('the variant of a barcode (S31)', () => {
  it('is nullable and belongs to the same business', async () => {
    target = await migrated();
    await allowSecondBusiness();
    const first = await seedBusiness('A');
    const second = await seedBusiness('B');
    const productId = await seedProduct(first, 'REF-001');
    const variantId = await seedVariant({ seed: first, productId, sku: 'VAR-001' });
    const foreignProduct = await seedProduct(second, 'REF-001');
    const foreignVariant = await seedVariant({
      seed: second,
      productId: foreignProduct,
      sku: 'VAR-001',
    });

    const insert = (options: {
      readonly product: string;
      readonly code: string;
      readonly variant: string | null;
    }): Promise<unknown> =>
      db().query(
        `insert into catalog_barcode (business_id, product_id, code, variant_id)
         values ($1, $2, $3, $4)`,
        [first.businessId, options.product, options.code, options.variant],
      );

    await expect(insert({ product: productId, code: '7590000000001', variant: null })).resolves
      .toBeDefined();
    await expect(
      insert({ product: productId, code: '7590000000002', variant: variantId }),
    ).resolves.toBeDefined();
    // `23503`: a barcode cannot name the variant of another business.
    expect(
      await failureCode(
        insert({ product: productId, code: '7590000000003', variant: foreignVariant }),
      ),
    ).toBe('23503');
  });
});

/**
 * Migration 0008 against a real PostgreSQL (S40).
 *
 * The rules a later use case must not be able to bypass are the ones the database
 * can answer alone: the single default list, a default that is active, the
 * non-overlap of two prices of the same key in time (an exclusion constraint over
 * `btree_gist`), the composite keys that keep a list, a product, a variant and a
 * unit inside one business, and the least-privilege grants of `mipyme_app`.
 */

interface PriceSeed {
  readonly listId: string;
  readonly productId: string;
  readonly unitId: string;
}

async function allowPriceSeeds(seed: Seed): Promise<PriceSeed> {
  const listId = await seedPriceList(seed);
  const productId = await seedProduct(seed, 'REF-PRICE');

  return { listId, productId, unitId: seed.unitId };
}

async function seedPriceList(
  seed: Seed,
  name = 'Minorista',
  options: { readonly isDefault?: boolean; readonly isActive?: boolean } = {},
): Promise<string> {
  const list = await db().query<{ id: string }>(
    `insert into catalog_price_list (business_id, name, is_default, is_active)
     values ($1, $2, $3, $4) returning id`,
    [seed.businessId, name, options.isDefault ?? false, options.isActive ?? true],
  );

  return list.rows[0]?.id as string;
}

/** One price row of the key; `from` and `to` are ISO instants. */
async function seedPrice(options: {
  readonly seed: Seed;
  readonly key: PriceSeed;
  readonly from: string;
  readonly to?: string | null;
  readonly currency?: string;
  readonly amount?: string;
  readonly variantId?: string | null;
  readonly listId?: string;
  readonly productId?: string;
  readonly unitId?: string;
}): Promise<string> {
  const price = await db().query<{ id: string }>(
    `insert into catalog_price
       (business_id, price_list_id, product_id, variant_id, unit_id, currency, amount,
        valid_from, valid_to, actor_user_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
    [
      options.seed.businessId,
      options.listId ?? options.key.listId,
      options.productId ?? options.key.productId,
      options.variantId ?? null,
      options.unitId ?? options.key.unitId,
      options.currency ?? 'CUP',
      options.amount ?? '10',
      options.from,
      options.to ?? null,
      await seedActor(options.seed),
    ],
  );

  return price.rows[0]?.id as string;
}

/** The actor of a price: the identity user that sets it (S16). */
async function seedActor(seed: Seed): Promise<string> {
  const user = await db().query<{ id: string }>(
    `insert into identity_user (business_id, full_name, username, password_hash, role)
     values ($1, 'Ana', 'ana-' || gen_random_uuid(), 'hash', 'cashier') returning id`,
    [seed.businessId],
  );

  return user.rows[0]?.id as string;
}

describe('catalog migration 0008 (S40)', () => {
  it('adds the two tables of block C3 with their columns', async () => {
    target = await migrated();

    const columns = await db().query<{ table_name: string; column_name: string; data_type: string }>(
      `select table_name, column_name, data_type from information_schema.columns
        where table_schema = $1 and table_name in ('catalog_price', 'catalog_price_list')
        order by table_name, ordinal_position`,
      [db().schema],
    );
    const shape = columns.rows.map((row) => `${row.table_name}.${row.column_name}:${row.data_type}`);

    expect(shape).toEqual([
      'catalog_price.id:uuid',
      'catalog_price.business_id:uuid',
      'catalog_price.price_list_id:uuid',
      'catalog_price.product_id:uuid',
      'catalog_price.variant_id:uuid',
      'catalog_price.unit_id:uuid',
      'catalog_price.currency:text',
      'catalog_price.amount:numeric',
      'catalog_price.valid_from:timestamp with time zone',
      'catalog_price.valid_to:timestamp with time zone',
      'catalog_price.created_at:timestamp with time zone',
      'catalog_price.actor_user_id:uuid',
      'catalog_price_list.id:uuid',
      'catalog_price_list.business_id:uuid',
      'catalog_price_list.name:text',
      'catalog_price_list.is_default:boolean',
      'catalog_price_list.is_active:boolean',
      'catalog_price_list.created_at:timestamp with time zone',
    ]);
  });

  it('keeps exactly one default list per business', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');
    const first = await seedPriceList(seed, 'Minorista', { isDefault: true });
    const second = await seedPriceList(seed, 'Mayorista');

    // `23505`: the partial unique index, not the use case, is the last guard.
    expect(
      await failureCode(
        db().query(`update catalog_price_list set is_default = true where id = $1`, [second]),
      ),
    ).toBe('23505');

    // Moving the flag in one transaction clears the old one first, which is what
    // S35 asks the use case to do: one connection, one transaction.
    const client = new pg.Client({ connectionString: db().ownerDatabaseUrl });
    await client.connect();
    try {
      await client.query('begin');
      await client.query(`update catalog_price_list set is_default = false where id = $1`, [first]);
      await client.query(`update catalog_price_list set is_default = true where id = $1`, [second]);
      await client.query('commit');
    } finally {
      await client.end();
    }

    const defaults = await db().query<{ name: string }>(
      `select name from catalog_price_list where business_id = $1 and is_default`,
      [seed.businessId],
    );
    expect(defaults.rows.map((row) => row.name)).toEqual(['Mayorista']);
  });

  it('refuses a default list that is not active', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');

    // `23514`: the check of S35, so the default can always be used.
    expect(
      await failureCode(
        db().query(
          `insert into catalog_price_list (business_id, name, is_default, is_active)
           values ($1, 'Minorista', true, false)`,
          [seed.businessId],
        ),
      ),
    ).toBe('23514');
  });

  it('refuses an overlapping range and accepts two ranges that touch (S36)', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');
    const key = await allowPriceSeeds(seed);

    await expect(
      seedPrice({ seed, key, from: '2026-01-01T00:00:00Z', to: '2026-02-01T00:00:00Z' }),
    ).resolves.toEqual(expect.any(String));

    // `23P01`: exclusion_violation, the 409 of `overlappingPrice`.
    expect(
      await failureCode(
        seedPrice({ seed, key, from: '2026-01-15T00:00:00Z', to: '2026-03-01T00:00:00Z' }),
      ),
    ).toBe('23P01');
    // The range is half-open: [a, b) then [b, c) touches and is accepted.
    await expect(
      seedPrice({ seed, key, from: '2026-02-01T00:00:00Z', to: '2026-03-01T00:00:00Z' }),
    ).resolves.toEqual(expect.any(String));
    // And an open price overlaps everything that starts after it.
    await expect(
      seedPrice({ seed, key, from: '2026-03-01T00:00:00Z' }),
    ).resolves.toEqual(expect.any(String));
    expect(
      await failureCode(
        seedPrice({ seed, key, from: '2027-01-01T00:00:00Z' }),
      ),
    ).toBe('23P01');
  });

  it('keeps the variant price and the product-level price apart (S36)', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');
    const key = await allowPriceSeeds(seed);
    const variantId = await seedVariant({
      seed,
      productId: key.productId,
      sku: 'VAR-PRICE',
    });

    // The same key differs in the variant and in the currency, so neither is a
    // duplicate of the product-level price in another time range.
    await expect(
      seedPrice({ seed, key, from: '2026-01-01T00:00:00Z', to: '2026-02-01T00:00:00Z' }),
    ).resolves.toEqual(expect.any(String));
    await expect(
      seedPrice({
        seed,
        key,
        from: '2026-01-01T00:00:00Z',
        to: '2026-02-01T00:00:00Z',
        variantId,
      }),
    ).resolves.toEqual(expect.any(String));
    await expect(
      seedPrice({
        seed,
        key,
        from: '2026-01-01T00:00:00Z',
        to: '2026-02-01T00:00:00Z',
        currency: 'USD',
      }),
    ).resolves.toEqual(expect.any(String));
    expect(
      await failureCode(
        seedPrice({ seed, key, from: '2026-01-01T00:00:00Z', to: '2026-02-01T00:00:00Z' }),
      ),
    ).toBe('23P01');
  });

  it('refuses a price row whose amount is negative or whose currency is unknown', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');
    const key = await allowPriceSeeds(seed);

    expect(
      await failureCode(
        seedPrice({ seed, key, from: '2026-01-01T00:00:00Z', amount: '-1' }),
      ),
    ).toBe('23514');
    expect(
      await failureCode(
        seedPrice({ seed, key, from: '2026-01-01T00:00:00Z', currency: 'XXX' }),
      ),
    ).toBe('23514');
    expect(
      await failureCode(
        seedPrice({
          seed,
          key,
          from: '2026-02-01T00:00:00Z',
          to: '2026-01-01T00:00:00Z',
        }),
      ),
    ).toBe('23514');
  });

  it('keeps the list, the product, the variant and the unit inside the business (S6, S40)', async () => {
    target = await migrated();
    await allowSecondBusiness();
    const first = await seedBusiness('A');
    const second = await seedBusiness('B');
    const key = await allowPriceSeeds(first);
    const foreign = await allowPriceSeeds(second);
    const foreignVariant = await seedVariant({
      seed: second,
      productId: foreign.productId,
      sku: 'VAR-FOREIGN',
    });

    // `23503`: the composite keys, not the use case, keep the business.
    for (const options of [
      { listId: foreign.listId },
      { productId: foreign.productId },
      { unitId: foreign.unitId },
    ]) {
      expect(
        await failureCode(seedPrice({ seed: first, key, from: '2026-01-01T00:00:00Z', ...options })),
        JSON.stringify(options),
      ).toBe('23503');
    }
    // A variant of another business is refused as well.
    expect(
      await failureCode(
        seedPrice({ seed: first, key, from: '2026-01-01T00:00:00Z', variantId: foreignVariant }),
      ),
    ).toBe('23503');
  });

  it('refuses a variant of another product of the same business (S36)', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');
    const key = await allowPriceSeeds(seed);
    const otherProduct = await seedProduct(seed, 'REF-OTHER');
    const foreignVariant = await seedVariant({
      seed,
      productId: otherProduct,
      sku: 'VAR-OTHER',
    });

    // The three-column key names the product and the variant together, so the
    // use case cannot store a variant price under another product by mistake.
    expect(
      await failureCode(
        seedPrice({ seed, key, from: '2026-01-01T00:00:00Z', variantId: foreignVariant }),
      ),
    ).toBe('23503');
  });

  it('lets mipyme_app read, insert and update both tables, and never delete', async () => {
    target = await migrated();
    const seed = await seedBusiness('A');
    const key = await allowPriceSeeds(seed);
    const actorUserId = await seedActor(seed);

    const client = new pg.Client({
      connectionString: db().databaseUrl,
      connectionTimeoutMillis: 5_000,
    });
    await client.connect();
    try {
      // The insert proves the grants *and* that the extension-backed exclusion
      // constraint works for the limited role without an extra grant.
      await client.query(
        `insert into catalog_price
           (business_id, price_list_id, product_id, unit_id, currency, amount,
            valid_from, actor_user_id)
         values ($1, $2, $3, $4, 'CUP', '10', '2026-01-01T00:00:00Z', $5)`,
        [seed.businessId, key.listId, key.productId, key.unitId, actorUserId],
      );
      await client.query(`update catalog_price_list set name = name where id = $1`, [key.listId]);
      await expect(
        client.query(`delete from catalog_price where price_list_id = $1`, [key.listId]),
      ).rejects.toThrow();
      await expect(
        client.query(`delete from catalog_price_list where id = $1`, [key.listId]),
      ).rejects.toThrow();
      const selected = await client.query<{ amount: string }>(
        `select amount from catalog_price where price_list_id = $1`,
        [key.listId],
      );
      expect(selected.rows).toEqual([{ amount: '10.00000000' }]);
    } finally {
      await client.end();
    }
  });
});
