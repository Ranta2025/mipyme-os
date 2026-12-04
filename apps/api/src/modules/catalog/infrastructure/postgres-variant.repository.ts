import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Variant } from '../domain/catalog-types';
import type {
  NewVariant,
  VariantActiveChange,
  VariantEdit,
  VariantReference,
  VariantRepository,
  VariantRowsReference,
} from '../application/ports/variant.repository';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { postgresErrorCode } from '../../../platform/database/postgres-errors';
import { DuplicateSkuError, DuplicateVariantCombinationError } from '../domain/catalog-errors';
import { catalogVariant } from './catalog.schema';

/**
 * Drizzle adapter of `VariantRepository` (S30, S31).
 *
 * Every statement goes through `currentTransaction()`.
 *
 * Two unique rules answer the same SQLSTATE and must not be confused:
 *
 * - `catalog_variant_product_attributes_key_unique` is the combination of the
 *   product (S30), which is its own `409`;
 * - anything else — `catalog_variant_business_sku_lower_unique` or the trigger
 *   `catalog_sku_namespace_unique` of migration 0007, which shares the namespace
 *   with the product SKUs — is the duplicate SKU. The trigger raises the same
 *   `23505` and names the rule in `CONSTRAINT`, so two parallel creations leave
 *   exactly one winner whether the other row is a variant or a product.
 *
 * `lockInProduct` takes the row **inside one product**: a variant of another
 * product is not found, which is what makes a barcode naming it a `404` (S31).
 */
const columns = {
  id: catalogVariant.id,
  businessId: catalogVariant.businessId,
  productId: catalogVariant.productId,
  sku: catalogVariant.sku,
  name: catalogVariant.name,
  attributes: catalogVariant.attributes,
  attributesKey: catalogVariant.attributesKey,
  isActive: catalogVariant.isActive,
};

const COMBINATION_CONSTRAINT = 'catalog_variant_product_attributes_key_unique';

/**
 * The name of the constraint a `23505` broke, when the server reports it.
 *
 * The drizzle adapter wraps the driver error (decision 0001), so both the error
 * and its cause are inspected. A `23505` without a name stays a duplicate SKU,
 * which is the rule every writer of this table shares.
 */
function uniqueConstraintOf(error: unknown): string | undefined {
  for (const candidate of [error, (error as { cause?: unknown } | null)?.cause]) {
    if (typeof candidate !== 'object' || candidate === null) {
      continue;
    }
    const constraint = (candidate as { constraint?: unknown }).constraint;
    if (typeof constraint === 'string') {
      return constraint;
    }
  }
  return undefined;
}

function translateUniqueViolation(error: unknown): never {
  if (postgresErrorCode(error) !== '23505') {
    throw error;
  }
  if (uniqueConstraintOf(error) === COMBINATION_CONSTRAINT) {
    throw new DuplicateVariantCombinationError();
  }
  throw new DuplicateSkuError();
}

export class PostgresVariantRepository implements VariantRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async listForProduct(businessId: string, productId: string): Promise<readonly Variant[]> {
    return await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(catalogVariant)
      .where(
        and(eq(catalogVariant.businessId, businessId), eq(catalogVariant.productId, productId)),
      )
      .orderBy(sql`lower(${catalogVariant.name})`, asc(catalogVariant.id));
  }

  async findInBusiness(id: string, businessId: string): Promise<Variant | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(catalogVariant)
      .where(and(eq(catalogVariant.id, id), eq(catalogVariant.businessId, businessId)))
      .limit(1);
    return rows[0];
  }

  async lockInBusiness(id: string, businessId: string): Promise<Variant | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(catalogVariant)
      .where(and(eq(catalogVariant.id, id), eq(catalogVariant.businessId, businessId)))
      // The row lock of an edit or a state action: two edits serialise on it.
      .for('update');
    return rows[0];
  }

  async lockInProduct(input: VariantReference): Promise<Variant | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(catalogVariant)
      .where(
        and(
          eq(catalogVariant.id, input.id),
          eq(catalogVariant.businessId, input.businessId),
          eq(catalogVariant.productId, input.productId),
        ),
      )
      .for(input.strength);
    return rows[0];
  }

  async lockRows(input: VariantRowsReference): Promise<readonly Variant[]> {
    const ids = [...new Set(input.ids)].sort();
    if (ids.length === 0) {
      return [];
    }
    return await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(catalogVariant)
      .where(and(eq(catalogVariant.businessId, input.businessId), inArray(catalogVariant.id, ids)))
      // The fixed order of decisions 0007/0013: `id` ascending, so two writers that
      // name the same variants in another order never wait in a cycle.
      .orderBy(asc(catalogVariant.id))
      .for(input.strength);
  }

  async countForProduct(businessId: string, productId: string): Promise<number> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select({ total: sql<number>`count(*)::int` })
      .from(catalogVariant)
      .where(
        and(eq(catalogVariant.businessId, businessId), eq(catalogVariant.productId, productId)),
      );
    return rows[0]?.total ?? 0;
  }

  async countByProduct(
    businessId: string,
    productIds: readonly string[],
  ): Promise<ReadonlyMap<string, number>> {
    const ids = [...new Set(productIds)];
    if (ids.length === 0) {
      return new Map();
    }
    const rows = await this.unitOfWork
      .currentTransaction()
      .select({ productId: catalogVariant.productId, total: sql<number>`count(*)::int` })
      .from(catalogVariant)
      .where(and(eq(catalogVariant.businessId, businessId), inArray(catalogVariant.productId, ids)))
      .groupBy(catalogVariant.productId);
    // Only the products that have variants appear: a missing one has none (S32).
    return new Map(rows.map((row) => [row.productId, row.total]));
  }

  async create(input: NewVariant): Promise<Variant> {
    try {
      const rows = await this.unitOfWork
        .currentTransaction()
        .insert(catalogVariant)
        .values({
          businessId: input.businessId,
          productId: input.productId,
          sku: input.sku,
          name: input.name,
          attributes: { ...input.attributes },
          attributesKey: input.attributesKey,
        })
        .returning(columns);
      const row = rows[0];
      if (row === undefined) {
        throw new Error('La inserción de la variante no devolvió ninguna fila.');
      }
      return row;
    } catch (error) {
      translateUniqueViolation(error);
    }
  }

  async update(input: VariantEdit): Promise<Variant | undefined> {
    try {
      const rows = await this.unitOfWork
        .currentTransaction()
        .update(catalogVariant)
        .set({
          sku: input.sku,
          name: input.name,
          attributes: { ...input.attributes },
          attributesKey: input.attributesKey,
        })
        .where(
          and(eq(catalogVariant.id, input.id), eq(catalogVariant.businessId, input.businessId)),
        )
        .returning(columns);
      return rows[0];
    } catch (error) {
      translateUniqueViolation(error);
    }
  }

  async setActive(input: VariantActiveChange): Promise<Variant | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .update(catalogVariant)
      .set({ isActive: input.isActive })
      .where(and(eq(catalogVariant.id, input.id), eq(catalogVariant.businessId, input.businessId)))
      .returning(columns);
    return rows[0];
  }
}
