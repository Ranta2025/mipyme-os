import { CategoryCycleError } from './catalog-errors';

/**
 * The category tree (S8).
 *
 * Categories form a tree, so a move has to be checked against the ancestors of
 * the new parent: a category inside itself would be a cycle, and so would a move
 * under one of its own descendants. The database cannot express that rule with a
 * check constraint (it would have to count rows), so the domain walks the tree —
 * and it walks it with a visited set, because a tree repaired by hand could
 * already hold a cycle and the request must answer instead of hanging.
 *
 * `parentOf` keeps this file free of storage: the use case passes a function that
 * reads the business's categories once, so the walk does not query per level.
 */

/** Reads the parent of a category, or `null` for a root; `undefined` when unknown. */
export type ParentOf = (categoryId: string) => string | null | undefined;

/**
 * Whether `candidateId` is `ancestorId` or sits below it.
 *
 * @throws CategoryCycleError when the stored tree already holds a cycle, because
 * no answer would be true about it.
 */
export function isSelfOrDescendant(
  ancestorId: string,
  candidateId: string,
  parentOf: ParentOf,
): boolean {
  const visited = new Set<string>();
  let current: string | null | undefined = candidateId;

  while (current !== null && current !== undefined) {
    if (current === ancestorId) {
      return true;
    }
    if (visited.has(current)) {
      throw new CategoryCycleError();
    }
    visited.add(current);
    current = parentOf(current);
  }

  return false;
}

/** Levels above a category: a root is 0. Throws on a stored cycle, like the walk. */
export function categoryDepth(categoryId: string, parentOf: ParentOf): number {
  const visited = new Set<string>();
  let depth = 0;
  let current: string | null | undefined = parentOf(categoryId);

  while (current !== null && current !== undefined) {
    if (visited.has(current)) {
      throw new CategoryCycleError();
    }
    visited.add(current);
    depth += 1;
    current = parentOf(current);
  }

  return depth;
}

/**
 * Refuses a move that would break the tree (S8): a category cannot become its own
 * parent, nor sit under one of its own descendants. Moving to the root and to an
 * unrelated branch are both allowed.
 */
export function assertNoCategoryCycle(options: {
  readonly categoryId: string;
  readonly newParentId: string | null;
  readonly parentOf: ParentOf;
}): void {
  const { categoryId, newParentId, parentOf } = options;

  if (newParentId === null) {
    return;
  }
  if (isSelfOrDescendant(categoryId, newParentId, parentOf)) {
    throw new CategoryCycleError();
  }
}
