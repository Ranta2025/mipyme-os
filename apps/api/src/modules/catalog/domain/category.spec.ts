import { describe, expect, it } from 'vitest';
import { CategoryCycleError } from './catalog-errors';
import { assertNoCategoryCycle, categoryDepth, isSelfOrDescendant } from './category';

/**
 * S8: the categories form a tree, so a move that would make a category its own
 * ancestor is refused. The walk is pure and lives in the domain, so the use case
 * and the tree screen ask the same question and the answer does not depend on the
 * order the rows came back in.
 */

/** A tiny tree: 1 -> (2 -> (3), 4). */
const PARENTS: Readonly<Record<string, string | null>> = {
  '1': null,
  '2': '1',
  '3': '2',
  '4': '1',
};

function parentOf(id: string): string | null {
  return PARENTS[id] ?? null;
}

describe('category tree (S8)', () => {
  it('walks the ancestors of a node from the node upward', () => {
    expect(categoryDepth('1', parentOf)).toBe(0);
    expect(categoryDepth('2', parentOf)).toBe(1);
    expect(categoryDepth('3', parentOf)).toBe(2);
  });

  it('recognises a node, its children and its descendants', () => {
    expect(isSelfOrDescendant('1', '1', parentOf)).toBe(true);
    expect(isSelfOrDescendant('1', '3', parentOf)).toBe(true);
    expect(isSelfOrDescendant('1', '4', parentOf)).toBe(true);
    // A sibling is not a descendant, and neither is an unrelated node.
    expect(isSelfOrDescendant('2', '4', parentOf)).toBe(false);
    expect(isSelfOrDescendant('4', '2', parentOf)).toBe(false);
  });
});

describe('refusing a cycle (S8)', () => {
  it('allows a move to the root and to an unrelated branch', () => {
    expect(() => assertNoCategoryCycle({ categoryId: '3', newParentId: null, parentOf })).not.toThrow();
    expect(() => assertNoCategoryCycle({ categoryId: '2', newParentId: '4', parentOf })).not.toThrow();
    // A rename that keeps the parent is not a cycle either.
    expect(() => assertNoCategoryCycle({ categoryId: '3', newParentId: '2', parentOf })).not.toThrow();
  });

  it('refuses a category as its own parent', () => {
    expect(() => assertNoCategoryCycle({ categoryId: '2', newParentId: '2', parentOf })).toThrow(
      CategoryCycleError,
    );
  });

  it('refuses a move under a direct child or a deep descendant', () => {
    expect(() => assertNoCategoryCycle({ categoryId: '2', newParentId: '3', parentOf })).toThrow(
      CategoryCycleError,
    );
    expect(() => assertNoCategoryCycle({ categoryId: '1', newParentId: '3', parentOf })).toThrow(
      CategoryCycleError,
    );
  });

  it('refuses a parent that would sit inside the moved category', () => {
    // Moving 1 under 4 puts 1 inside its own descendant's sibling chain: 4's
    // ancestor is 1, so the move is a cycle too.
    expect(() => assertNoCategoryCycle({ categoryId: '1', newParentId: '4', parentOf })).toThrow(
      CategoryCycleError,
    );
  });

  it('terminates even on a tree that already holds a cycle', () => {
    // Data repaired by hand could already be wrong; the walk must answer instead
    // of hanging the request.
    const broken = (id: string): string | null => (id === 'a' ? 'b' : id === 'b' ? 'a' : null);

    expect(() => assertNoCategoryCycle({ categoryId: 'x', newParentId: 'a', parentOf: broken })).toThrow(
      CategoryCycleError,
    );
  });
});
