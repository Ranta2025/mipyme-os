import { and, eq, sql } from 'drizzle-orm';
import type { Category } from '../domain/catalog-types';
import type {
  CategoryActiveChange,
  CategoryEdit,
  CategoryRepository,
  NewCategory,
} from '../application/ports/category.repository';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { DuplicateCategoryNameError } from '../domain/catalog-errors';
import { catalogCategory } from './catalog.schema';
import { isUniqueViolation } from './postgres-catalog-errors';

/**
 * Drizzle adapter of `CategoryRepository` (S8).
 *
 * Every statement goes through `currentTransaction()`, so a repository call is
 * part of the use case's unit and never writes on its own. The unique index
 * `catalog_category_sibling_name_lower_unique` is what decides the sibling rule
 * ignoring case — also at the root level, through the `coalesce` of its
 * definition — and a `23505` becomes the 409 of the contract here, the only place
 * that knows SQLSTATE codes.
 *
 * `lockAllInBusiness` is the documented fixed order of a move: **every category
 * row of the business in `id` ascending order**, taken before the tree is walked.
 * A move cannot know which ancestors it needs until it has read them, so locking
 * one node and discovering the next would let two moves interleave and close a
 * cycle; taking the rows in one deterministic order is what makes the second move
 * wait and then see the committed tree.
 */
const columns = {
  id: catalogCategory.id,
  businessId: catalogCategory.businessId,
  name: catalogCategory.name,
  parentId: catalogCategory.parentId,
  isActive: catalogCategory.isActive,
};

export class PostgresCategoryRepository implements CategoryRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async listAll(businessId: string): Promise<readonly Category[]> {
    return await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(catalogCategory)
      .where(eq(catalogCategory.businessId, businessId))
      .orderBy(sql`lower(${catalogCategory.name})`, catalogCategory.id);
  }

  async lockAllInBusiness(businessId: string): Promise<readonly Category[]> {
    return await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(catalogCategory)
      .where(eq(catalogCategory.businessId, businessId))
      // `id` ascending is the fixed order of decision 0013 / this block's lock.
      .orderBy(catalogCategory.id)
      .for('update');
  }

  async findInBusiness(id: string, businessId: string): Promise<Category | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(catalogCategory)
      .where(and(eq(catalogCategory.id, id), eq(catalogCategory.businessId, businessId)))
      .limit(1);
    return rows[0];
  }

  async create(input: NewCategory): Promise<Category> {
    try {
      const rows = await this.unitOfWork
        .currentTransaction()
        .insert(catalogCategory)
        .values({
          businessId: input.businessId,
          name: input.name,
          parentId: input.parentId,
        })
        .returning(columns);
      const row = rows[0];
      if (row === undefined) {
        throw new Error('La inserción de la categoría no devolvió ninguna fila.');
      }
      return row;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DuplicateCategoryNameError();
      }
      throw error;
    }
  }

  async update(input: CategoryEdit): Promise<Category | undefined> {
    try {
      const rows = await this.unitOfWork
        .currentTransaction()
        .update(catalogCategory)
        .set({ name: input.name, parentId: input.parentId })
        .where(
          and(eq(catalogCategory.id, input.id), eq(catalogCategory.businessId, input.businessId)),
        )
        .returning(columns);
      return rows[0];
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DuplicateCategoryNameError();
      }
      throw error;
    }
  }

  async setActive(input: CategoryActiveChange): Promise<Category | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .update(catalogCategory)
      .set({ isActive: input.isActive })
      .where(
        and(eq(catalogCategory.id, input.id), eq(catalogCategory.businessId, input.businessId)),
      )
      .returning(columns);
    return rows[0];
  }
}
