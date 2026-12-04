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
