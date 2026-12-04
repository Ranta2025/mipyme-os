import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { Barcode } from '../domain/catalog-types';
import type {
  BarcodeActiveChange,
  BarcodeRepository,
  NewBarcode,
} from '../application/ports/barcode.repository';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { DuplicateBarcodeError } from '../domain/catalog-errors';
import { catalogBarcode } from './catalog.schema';
import { isUniqueViolation } from './postgres-catalog-errors';

/**
 * Drizzle adapter of `BarcodeRepository` (S11).
 *
 * Every statement goes through `currentTransaction()`. The unique index
 * `catalog_barcode_business_code_unique` decides the rule on the exact code — two
 * codes that differ in case are two codes to a scanner — and a `23505` becomes
 * `DuplicateBarcodeError` here, so two parallel creations leave one winner.
 *
 * `findByCode` answers an active code only: a deactivated barcode is history and
 * a scan of it must not find a product any more.
 */
const columns = {
  id: catalogBarcode.id,
  businessId: catalogBarcode.businessId,
  productId: catalogBarcode.productId,
  variantId: catalogBarcode.variantId,
  unitId: catalogBarcode.unitId,
  code: catalogBarcode.code,
  isActive: catalogBarcode.isActive,
};

export class PostgresBarcodeRepository implements BarcodeRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async listForProduct(businessId: string, productId: string): Promise<readonly Barcode[]> {
    return await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(catalogBarcode)
      .where(
        and(eq(catalogBarcode.businessId, businessId), eq(catalogBarcode.productId, productId)),
      )
      .orderBy(asc(catalogBarcode.code), asc(catalogBarcode.id));
  }

  async findInBusiness(id: string, businessId: string): Promise<Barcode | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(catalogBarcode)
      .where(and(eq(catalogBarcode.id, id), eq(catalogBarcode.businessId, businessId)))
      .limit(1);
    return rows[0];
  }

  async findByCode(businessId: string, code: string): Promise<Barcode | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(catalogBarcode)
      .where(
        and(
          eq(catalogBarcode.businessId, businessId),
          eq(catalogBarcode.code, code),
          eq(catalogBarcode.isActive, true),
        ),
      )
      .limit(1);
    return rows[0];
  }

  async countActiveWithoutVariant(businessId: string, productId: string): Promise<number> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select({ total: sql<number>`count(*)::int` })
      .from(catalogBarcode)
      .where(
        and(
          eq(catalogBarcode.businessId, businessId),
          eq(catalogBarcode.productId, productId),
          eq(catalogBarcode.isActive, true),
          isNull(catalogBarcode.variantId),
        ),
      );
    return rows[0]?.total ?? 0;
  }

  async create(input: NewBarcode): Promise<Barcode> {
    try {
      const rows = await this.unitOfWork
        .currentTransaction()
        .insert(catalogBarcode)
        .values({
          businessId: input.businessId,
          productId: input.productId,
          code: input.code,
          variantId: input.variantId,
          unitId: input.unitId,
        })
        .returning(columns);
      const row = rows[0];
      if (row === undefined) {
        throw new Error('La inserción del código de barras no devolvió ninguna fila.');
      }
      return row;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DuplicateBarcodeError();
      }
      throw error;
    }
  }

  async setActive(input: BarcodeActiveChange): Promise<Barcode | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .update(catalogBarcode)
      .set({ isActive: input.isActive })
      .where(and(eq(catalogBarcode.id, input.id), eq(catalogBarcode.businessId, input.businessId)))
      .returning(columns);
    return rows[0];
  }
}
