import type {
  CategorySummary,
  CreateCategoryRequest,
  UpdateCategoryRequest,
} from '@mipyme-os/contracts';
import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { CatalogActorRepository } from './ports/catalog-actor.repository';
import type { CatalogAuditRepository } from './ports/catalog-audit.repository';
import type { CategoryRepository } from './ports/category.repository';
import type { CatalogSession } from './catalog-actor';
import { requireCatalogManager, requireCatalogViewer } from './catalog-actor';
import { toCategorySummary } from './catalog-views';
import { assertCategoryName } from '../domain/catalog-values';
import { UnknownCategoryError } from '../domain/catalog-errors';
import { assertNoCategoryCycle, type ParentOf } from '../domain/category';
import type { Category } from '../domain/catalog-types';
import type { Clock } from '../domain/ports/clock.port';

/**
 * The category tree of the session's business (S8).
 *
 * Every operation runs in one unit of work: the actor is read from the database
 * inside it — role and active state, never from the session — so the permission
 * check and the change it authorises are one step (S12, decision 0007).
 *
 * **Lock order of the catalog**: a move locks every category row of the business
 * in `id` ascending order and then walks the tree it just locked. That is what
 * makes two concurrent moves of the same tree serialise: the second one sees the
 * tree the first one committed, so a pair of moves that alone are legal but
 * together would form a cycle ends with the loser answering 409 instead of
 * corrupting the tree. The catalog takes this one user row and its own category
 * rows — never a branch row, an admission lock or a second user row — and the
 * identity paths never take a catalog row, so no pair of paths can wait in a
 * cycle.
 *
 * Every change appends its audit row in the same unit, with the previous and the
 * new values; repeating the stored state is not a change and writes nothing.
 */
export const CATEGORY_SERVICE = Symbol('CategoryService');

export interface CategoryServiceDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly actors: CatalogActorRepository;
  readonly categories: CategoryRepository;
  readonly audit: CatalogAuditRepository;
  readonly clock: Clock;
}

/** Key of the root bucket of the tree, which has no parent id. */
const ROOT = '__root__';

export class CategoryService {
  constructor(private readonly deps: CategoryServiceDependencies) {}

  /** `GET /catalog/categories`: the whole tree, roots first (S8). */
  async list(session: CatalogSession): Promise<readonly CategorySummary[]> {
    return await this.deps.unitOfWork.run(async () => {
      const actor = await requireCatalogViewer(this.deps.actors, session);
      const rows = await this.deps.categories.listAll(actor.businessId);
      return flattenTree(rows);
    });
  }

  /** `POST /catalog/categories` (S8). */
  async create(
    session: CatalogSession,
    input: CreateCategoryRequest,
  ): Promise<CategorySummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireCatalogManager(this.deps.actors, session);
      // The interface already validated the body; a second assertion keeps an
      // internal caller from storing a name the column cannot hold (S8).
      const name = assertCategoryName(input.name);
      const parentId = input.parentId;

      if (parentId !== null) {
        const parent = await this.deps.categories.findInBusiness(parentId, actor.businessId);
        if (parent === undefined) {
          throw new UnknownCategoryError();
        }
      }

      const created = await this.deps.categories.create({
        businessId: actor.businessId,
        name,
        parentId,
      });
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: 'category_created',
        actorUserId: actor.id,
        targetKind: 'category',
        targetId: created.id,
        oldValues: null,
        newValues: { name: created.name, parentId: created.parentId },
        occurredAt: now,
      });
      return toCategorySummary(created);
    });
  }

  /** `PATCH /catalog/categories/:categoryId`: rename and move in one request (S8). */
  async update(
    session: CatalogSession,
    categoryId: string,
    input: UpdateCategoryRequest,
  ): Promise<CategorySummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireCatalogManager(this.deps.actors, session);
      const name = assertCategoryName(input.name);

      // Every category row of the business, in `id` order, before the tree walk.
      const rows = await this.deps.categories.lockAllInBusiness(actor.businessId);
      const current = rows.find((category) => category.id === categoryId);
      if (current === undefined) {
        throw new UnknownCategoryError();
      }
      if (input.parentId !== null && !rows.some((category) => category.id === input.parentId)) {
        throw new UnknownCategoryError();
      }
      const parentOf: ParentOf = (id) => rows.find((category) => category.id === id)?.parentId;
      assertNoCategoryCycle({ categoryId, newParentId: input.parentId, parentOf });

      if (current.name === name && current.parentId === input.parentId) {
        // Repeating the stored state is not a change and writes no audit row.
        return toCategorySummary(current);
      }

      const updated = await this.deps.categories.update({
        id: categoryId,
        businessId: actor.businessId,
        name,
        parentId: input.parentId,
      });
      if (updated === undefined) {
        throw new UnknownCategoryError();
      }
      if (updated.name !== current.name) {
        await this.deps.audit.append({
          businessId: actor.businessId,
          event: 'category_renamed',
          actorUserId: actor.id,
          targetKind: 'category',
          targetId: updated.id,
          oldValues: { name: current.name },
          newValues: { name: updated.name },
          occurredAt: now,
        });
      }
      if (updated.parentId !== current.parentId) {
        await this.deps.audit.append({
          businessId: actor.businessId,
          event: 'category_moved',
          actorUserId: actor.id,
          targetKind: 'category',
          targetId: updated.id,
          oldValues: { parentId: current.parentId },
          newValues: { parentId: updated.parentId },
          occurredAt: now,
        });
      }
      return toCategorySummary(updated);
    });
  }

  /** `POST /catalog/categories/:categoryId/deactivate`: the products stay (S8). */
  async deactivate(session: CatalogSession, categoryId: string): Promise<CategorySummary> {
    return await this.setActive(session, categoryId, false);
  }

  /** `POST /catalog/categories/:categoryId/reactivate` (S8). */
  async reactivate(session: CatalogSession, categoryId: string): Promise<CategorySummary> {
    return await this.setActive(session, categoryId, true);
  }

  private async setActive(
    session: CatalogSession,
    categoryId: string,
    isActive: boolean,
  ): Promise<CategorySummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireCatalogManager(this.deps.actors, session);
      const current = await this.deps.categories.findInBusiness(categoryId, actor.businessId);
      if (current === undefined) {
        throw new UnknownCategoryError();
      }
      if (current.isActive === isActive) {
        // Repeating the action succeeds without a second audit row.
        return toCategorySummary(current);
      }
      const updated = await this.deps.categories.setActive({
        id: current.id,
        businessId: actor.businessId,
        isActive,
      });
      if (updated === undefined) {
        throw new UnknownCategoryError();
      }
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: isActive ? 'category_reactivated' : 'category_deactivated',
        actorUserId: actor.id,
        targetKind: 'category',
        targetId: updated.id,
        oldValues: { isActive: current.isActive },
        newValues: { isActive: updated.isActive },
        occurredAt: now,
      });
      return toCategorySummary(updated);
    });
  }
}

/**
 * The tree flattened in pre-order: roots first, siblings by name ignoring case
 * (S8). The contract sends each node with its parent, so the panel can draw the
 * tree without rebuilding it, and the order is stable between two reads.
 *
 * A tree repaired by hand could hold a cycle; the walk keeps a visited set, so it
 * answers instead of looping, and any row it could not reach is appended at the
 * end rather than silently disappearing from the answer.
 */
function flattenTree(categories: readonly Category[]): readonly CategorySummary[] {
  const byParent = new Map<string, Category[]>();
  for (const category of categories) {
    const key = category.parentId ?? ROOT;
    const bucket = byParent.get(key);
    if (bucket === undefined) {
      byParent.set(key, [category]);
    } else {
      bucket.push(category);
    }
  }
  for (const bucket of byParent.values()) {
    sortSiblings(bucket);
  }

  const ordered: Category[] = [];
  const visited = new Set<string>();
  const walk = (parentId: string): void => {
    for (const category of byParent.get(parentId) ?? []) {
      if (visited.has(category.id)) {
        continue;
      }
      visited.add(category.id);
      ordered.push(category);
      walk(category.id);
    }
  };
  walk(ROOT);

  const unreachable = categories.filter((category) => !visited.has(category.id));
  sortSiblings(unreachable);
  return [...ordered, ...unreachable].map(toCategorySummary);
}

function sortSiblings(categories: Category[]): void {
  categories.sort(
    (left, right) =>
      left.name.toLowerCase().localeCompare(right.name.toLowerCase()) ||
      left.id.localeCompare(right.id),
  );
}
