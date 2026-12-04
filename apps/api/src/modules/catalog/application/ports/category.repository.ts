import type { Category } from '../../domain/catalog-types';

/**
 * Driven port: the categories of the session's business (S8).
 *
 * Every read is scoped by `businessId`, which comes from the session and never
 * from the request (S5): a category of another business is indistinguishable from
 * a missing one and answers the same 404.
 *
 * `listAll` answers the whole tree flattened, ordered by name; the use case turns
 * it into the pre-order tree of the contract. `lockAllInBusiness` is the lock of a
 * move: it takes **every category row of the business in `id` ascending order**
 * inside the unit of work, which is the fixed order of this block (a move reads
 * the ancestors it must walk, so it cannot lock one node and then discover it
 * needs another). Two concurrent moves therefore serialise, and the second one
 * sees the tree the first one committed and refuses a cycle instead of creating
 * one.
 *
 * `create` and `update` translate the unique violation of
 * `catalog_category_sibling_name_lower_unique` into
 * `DuplicateCategoryNameError`, so the sibling rule of S8 is decided by the
 * database and stays true for two parallel creations.
 */
export const CATEGORY_REPOSITORY = Symbol('CategoryRepository');

export interface NewCategory {
  readonly businessId: string;
  /** Already trimmed; uniqueness among its siblings ignores case. */
  readonly name: string;
  /** `null` for a root category. */
  readonly parentId: string | null;
}

export interface CategoryEdit {
  readonly id: string;
  readonly businessId: string;
  readonly name: string;
  readonly parentId: string | null;
}

export interface CategoryActiveChange {
  readonly id: string;
  readonly businessId: string;
  readonly isActive: boolean;
}

export interface CategoryRepository {
  /** Every category of the business, ordered by name and id (S8). */
  listAll(businessId: string): Promise<readonly Category[]>;
  /** Locks every category row of the business in `id` ascending order (S8). */
  lockAllInBusiness(businessId: string): Promise<readonly Category[]>;
  findInBusiness(id: string, businessId: string): Promise<Category | undefined>;
  /** @throws DuplicateCategoryNameError when a sibling already holds that name. */
  create(input: NewCategory): Promise<Category>;
  /** @throws DuplicateCategoryNameError when another sibling holds that name. */
  update(input: CategoryEdit): Promise<Category | undefined>;
  setActive(input: CategoryActiveChange): Promise<Category | undefined>;
}
