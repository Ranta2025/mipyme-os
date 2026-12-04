import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Product } from '../domain/catalog-types';
import type {
  NewProduct,
  ProductActiveChange,
  ProductEdit,
  ProductListInput,
  ProductLockStrength,
  ProductPage,
  ProductRepository,
  ProductWithUnit,
} from '../application/ports/product.repository';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { DuplicateSkuError } from '../domain/catalog-errors';
import { catalogProduct, catalogUnit } from './catalog.schema';
import { isUniqueViolation } from './postgres-catalog-errors';

/**
 * Drizzle adapter of `ProductRepository` (S10).
 *
 * Every statement goes through `currentTransaction()`. The unique index
 * `catalog_product_business_sku_lower_unique` decides the SKU rule ignoring case,
 * also for a deactivated product, and a `23505` becomes `DuplicateSkuError` here:
 * two parallel creations therefore leave exactly one winner.
 *
 * The page is a **keyset** over `(lower(name), id)` with `id` ascending as the
 * tiebreak, and it asks for one row more than the limit so the use case can tell
 * whether there is a next page. An offset page would repeat or skip a row when a
 * product is created while the caller walks the list.
 *
 * Every read joins the base unit, which is what a quantity of the product is
 * counted in (S9); a write locks only the product row, so two edits of the same
 * product serialise on it and nothing else waits.
 *
 * The kind and the tracking mode are written once, at creation (S14, S29); the
 * update statement does not touch them, so an edit cannot change either. The SKU
 * is now guarded by the trigger that shares the namespace with the variants
 * (S30), and its `23505` is the same `DuplicateSkuError` as the index would give.
 */
const productColumns = {
  id: catalogProduct.id,
  businessId: catalogProduct.businessId,
  sku: catalogProduct.sku,
  name: catalogProduct.name,
  categoryId: catalogProduct.categoryId,
  baseUnitId: catalogProduct.baseUnitId,
  type: catalogProduct.type,
  trackingMode: catalogProduct.trackingMode,
  soldByWeight: catalogProduct.soldByWeight,
  isActive: catalogProduct.isActive,
};

const unitColumns = {
  id: catalogUnit.id,
  businessId: catalogUnit.businessId,
  name: catalogUnit.name,
  symbol: catalogUnit.symbol,
  isActive: catalogUnit.isActive,
};

type ProductRow = { [Key in keyof typeof productColumns]: Product[Key] };

export class PostgresProductRepository implements ProductRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async list(businessId: string, input: ProductListInput): Promise<ProductPage> {
    // One row more than the page: its presence is the "there is more" answer.
    const limit = input.limit + 1;
    const cursor = input.cursor;
    const keyset =
      cursor === undefined
        ? undefined
        : sql`(lower(${catalogProduct.name}), ${catalogProduct.id}) > (${cursor.name.toLowerCase()}, ${cursor.id}::uuid)`;

    const rows = await this.unitOfWork
      .currentTransaction()
      .select({ product: productColumns, unit: unitColumns })
      .from(catalogProduct)
      .innerJoin(
        catalogUnit,
        and(
          eq(catalogUnit.businessId, catalogProduct.businessId),
          eq(catalogUnit.id, catalogProduct.baseUnitId),
        ),
      )
      .where(and(eq(catalogProduct.businessId, businessId), keyset))
      .orderBy(sql`lower(${catalogProduct.name})`, catalogProduct.id)
      .limit(limit);

    const page = rows.slice(0, input.limit).map((row) => ({
      product: row.product,
      baseUnit: row.unit,
    }));
    const last = page[page.length - 1];
    return {
      products: page,
      nextCursor:
        rows.length > input.limit && last !== undefined
          ? { name: last.product.name, id: last.product.id }
          : null,
    };
  }

  async findInBusiness(id: string, businessId: string): Promise<ProductWithUnit | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(productColumns)
      .from(catalogProduct)
      .where(and(eq(catalogProduct.id, id), eq(catalogProduct.businessId, businessId)))
      .limit(1);
    const row = rows[0];
    return row === undefined ? undefined : await this.withUnit(row, businessId);
  }

  async lockInBusiness(id: string, businessId: string): Promise<ProductWithUnit | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(productColumns)
      .from(catalogProduct)
      .where(and(eq(catalogProduct.id, id), eq(catalogProduct.businessId, businessId)))
      // The row lock of an edit or a state action: one row, so two edits serialise
      // on it and no other product waits.
      .for('update');
    const row = rows[0];
    return row === undefined ? undefined : await this.withUnit(row, businessId);
  }

  async lockRows(
    businessId: string,
    productIds: readonly string[],
    strength: ProductLockStrength,
  ): Promise<readonly Product[]> {
    const ids = [...new Set(productIds)].sort();
    if (ids.length === 0) {
      return [];
    }
    return await this.unitOfWork
      .currentTransaction()
      .select(productColumns)
      .from(catalogProduct)
      .where(and(eq(catalogProduct.businessId, businessId), inArray(catalogProduct.id, ids)))
      // The fixed order of decisions 0007/0013: `id` ascending, so two writers that
      // need the same rows never wait on each other in a cycle.
      .orderBy(asc(catalogProduct.id))
      .for(strength);
  }

  async create(input: NewProduct): Promise<ProductWithUnit> {
    try {
      const rows = await this.unitOfWork
        .currentTransaction()
        .insert(catalogProduct)
        .values({
          businessId: input.businessId,
          sku: input.sku,
          name: input.name,
          categoryId: input.categoryId,
          baseUnitId: input.baseUnitId,
          type: input.type,
          trackingMode: input.trackingMode ?? 'none',
          soldByWeight: input.soldByWeight,
        })
        .returning(productColumns);
      const row = rows[0];
      if (row === undefined) {
        throw new Error('La inserción del producto no devolvió ninguna fila.');
      }
      return await this.withUnit(row, input.businessId);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DuplicateSkuError();
      }
      throw error;
    }
  }

  async update(input: ProductEdit): Promise<ProductWithUnit | undefined> {
    try {
      const rows = await this.unitOfWork
        .currentTransaction()
        .update(catalogProduct)
        .set({
          sku: input.sku,
          name: input.name,
          categoryId: input.categoryId,
          baseUnitId: input.baseUnitId,
          soldByWeight: input.soldByWeight,
        })
        .where(
          and(eq(catalogProduct.id, input.id), eq(catalogProduct.businessId, input.businessId)),
        )
        .returning(productColumns);
      const row = rows[0];
      return row === undefined ? undefined : await this.withUnit(row, input.businessId);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DuplicateSkuError();
      }
      throw error;
    }
  }

  async setActive(input: ProductActiveChange): Promise<ProductWithUnit | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .update(catalogProduct)
      .set({ isActive: input.isActive })
      .where(and(eq(catalogProduct.id, input.id), eq(catalogProduct.businessId, input.businessId)))
      .returning(productColumns);
    const row = rows[0];
    return row === undefined ? undefined : await this.withUnit(row, input.businessId);
  }

  /** The base unit of the product (S9), read inside the same unit. */
  private async withUnit(product: Product, businessId: string): Promise<ProductWithUnit> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(unitColumns)
      .from(catalogUnit)
      .where(and(eq(catalogUnit.id, product.baseUnitId), eq(catalogUnit.businessId, businessId)))
      .limit(1);
    const baseUnit = rows[0];
    if (baseUnit === undefined) {
      throw new Error('El producto apunta a una unidad que no existe.');
    }
    return { product, baseUnit };
  }
}

export type { ProductRow };
