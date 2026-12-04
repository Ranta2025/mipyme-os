import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Unit, UnitConversion } from '../domain/catalog-types';
import type {
  NewUnit,
  NewUnitConversion,
  UnitActiveChange,
  UnitConversionFactorChange,
  UnitEdit,
  UnitLockStrength,
  UnitRepository,
} from '../application/ports/unit.repository';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { DuplicateUnitConversionError, DuplicateUnitError } from '../domain/catalog-errors';
import {
  catalogBarcode,
  catalogProduct,
  catalogUnit,
  catalogUnitConversion,
} from './catalog.schema';
import { isUniqueViolation } from './postgres-catalog-errors';

/**
 * Drizzle adapter of `UnitRepository` (S9).
 *
 * Every statement goes through `currentTransaction()`. The unique indexes on the
 * name and the symbol ignoring case, and the one on the ordered pair of units, are
 * what decide the conflicts: a `23505` becomes `DuplicateUnitError` or
 * `DuplicateUnitConversionError` here, so two parallel requests leave exactly one
 * winner.
 *
 * `isConversionInUse` answers with the two references this block has: a product
 * counted in one of the units, or a barcode that stands for one of them. When
 * stock and documents arrive they join this question, and the use case does not
 * change.
 */
const unitColumns = {
  id: catalogUnit.id,
  businessId: catalogUnit.businessId,
  name: catalogUnit.name,
  symbol: catalogUnit.symbol,
  isActive: catalogUnit.isActive,
};

const conversionColumns = {
  id: catalogUnitConversion.id,
  businessId: catalogUnitConversion.businessId,
  fromUnitId: catalogUnitConversion.fromUnitId,
  toUnitId: catalogUnitConversion.toUnitId,
  factor: catalogUnitConversion.factor,
};

/** Alias of `catalog_unit` for the destination of a conversion. */
const toUnit = alias(catalogUnit, 'conversion_to_unit');

export class PostgresUnitRepository implements UnitRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async list(businessId: string): Promise<readonly Unit[]> {
    return await this.unitOfWork
      .currentTransaction()
      .select(unitColumns)
      .from(catalogUnit)
      .where(eq(catalogUnit.businessId, businessId))
      .orderBy(sql`lower(${catalogUnit.name})`, catalogUnit.id);
  }

  async findInBusiness(id: string, businessId: string): Promise<Unit | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(unitColumns)
      .from(catalogUnit)
      .where(and(eq(catalogUnit.id, id), eq(catalogUnit.businessId, businessId)))
      .limit(1);
    return rows[0];
  }

  async lockRows(
    businessId: string,
    unitIds: readonly string[],
    strength: UnitLockStrength,
  ): Promise<readonly Unit[]> {
    const ids = [...new Set(unitIds)].sort();
    if (ids.length === 0) {
      return [];
    }
    return await this.unitOfWork
      .currentTransaction()
      .select(unitColumns)
      .from(catalogUnit)
      .where(and(eq(catalogUnit.businessId, businessId), inArray(catalogUnit.id, ids)))
      // The fixed order of decisions 0007/0013: `id` ascending, so two paths that
      // need the same rows never wait on each other in a cycle.
      .orderBy(asc(catalogUnit.id))
      .for(strength);
  }

  async create(input: NewUnit): Promise<Unit> {
    try {
      const rows = await this.unitOfWork
        .currentTransaction()
        .insert(catalogUnit)
        .values({ businessId: input.businessId, name: input.name, symbol: input.symbol })
        .returning(unitColumns);
      const row = rows[0];
      if (row === undefined) {
        throw new Error('La inserción de la unidad no devolvió ninguna fila.');
      }
      return row;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DuplicateUnitError();
      }
      throw error;
    }
  }

  async update(input: UnitEdit): Promise<Unit | undefined> {
    try {
      const rows = await this.unitOfWork
        .currentTransaction()
        .update(catalogUnit)
        .set({ name: input.name, symbol: input.symbol })
        .where(and(eq(catalogUnit.id, input.id), eq(catalogUnit.businessId, input.businessId)))
        .returning(unitColumns);
      return rows[0];
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DuplicateUnitError();
      }
      throw error;
    }
  }

  async setActive(input: UnitActiveChange): Promise<Unit | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .update(catalogUnit)
      .set({ isActive: input.isActive })
      .where(and(eq(catalogUnit.id, input.id), eq(catalogUnit.businessId, input.businessId)))
      .returning(unitColumns);
    return rows[0];
  }

  async listConversions(
    businessId: string,
    fromUnitId: string,
  ): Promise<readonly UnitConversion[]> {
    return await this.unitOfWork
      .currentTransaction()
      .select(conversionColumns)
      .from(catalogUnitConversion)
      .innerJoin(
        toUnit,
        and(
          eq(toUnit.businessId, catalogUnitConversion.businessId),
          eq(toUnit.id, catalogUnitConversion.toUnitId),
        ),
      )
      .where(
        and(
          eq(catalogUnitConversion.businessId, businessId),
          eq(catalogUnitConversion.fromUnitId, fromUnitId),
        ),
      )
      .orderBy(sql`lower(${toUnit.name})`, catalogUnitConversion.id);
  }

  async findConversionInBusiness(
    id: string,
    businessId: string,
  ): Promise<UnitConversion | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(conversionColumns)
      .from(catalogUnitConversion)
      .where(
        and(eq(catalogUnitConversion.id, id), eq(catalogUnitConversion.businessId, businessId)),
      )
      .limit(1);
    return rows[0];
  }

  async createConversion(input: NewUnitConversion): Promise<UnitConversion> {
    try {
      const rows = await this.unitOfWork
        .currentTransaction()
        .insert(catalogUnitConversion)
        .values({
          businessId: input.businessId,
          fromUnitId: input.fromUnitId,
          toUnitId: input.toUnitId,
          factor: input.factor,
        })
        .returning(conversionColumns);
      const row = rows[0];
      if (row === undefined) {
        throw new Error('La inserción de la conversión no devolvió ninguna fila.');
      }
      return row;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DuplicateUnitConversionError();
      }
      throw error;
    }
  }

  async updateConversionFactor(
    input: UnitConversionFactorChange,
  ): Promise<UnitConversion | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .update(catalogUnitConversion)
      .set({ factor: input.factor })
      .where(
        and(
          eq(catalogUnitConversion.id, input.id),
          eq(catalogUnitConversion.businessId, input.businessId),
        ),
      )
      .returning(conversionColumns);
    return rows[0];
  }

  async isConversionInUse(
    businessId: string,
    fromUnitId: string,
    toUnitId: string,
  ): Promise<boolean> {
    const pair = [fromUnitId, toUnitId];
    const product = await this.unitOfWork
      .currentTransaction()
      .select({ id: catalogProduct.id })
      .from(catalogProduct)
      .where(
        and(eq(catalogProduct.businessId, businessId), inArray(catalogProduct.baseUnitId, pair)),
      )
      .limit(1);
    if (product.length > 0) {
      return true;
    }
    const barcode = await this.unitOfWork
      .currentTransaction()
      .select({ id: catalogBarcode.id })
      .from(catalogBarcode)
      .where(and(eq(catalogBarcode.businessId, businessId), inArray(catalogBarcode.unitId, pair)))
      .limit(1);
    return barcode.length > 0;
  }
}
