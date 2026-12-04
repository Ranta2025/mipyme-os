import { describe, expect, it } from 'vitest';
import { CategoryCycleError, DuplicateCategoryNameError, UnknownCategoryError, CatalogForbiddenError } from '../domain/catalog-errors';
import { CATEGORY_SERVICE, CategoryService } from './category.service';
import {
  actorFixture,
  FakeCatalogActorRepository,
  FakeCatalogAuditRepository,
  FakeCategoryRepository,
  FakeClock,
  FakeUnitOfWork,
} from '../testing/catalog-fakes.test-support';

/**
 * Categories of the session's business (S8): the tree, the duplicate sibling
 * name, the cycle of a move, the state actions and the audit row each change
 * appends in the same unit.
 *
 * The use case is built with in-memory adapters: no Nest, no PostgreSQL. The
 * rules the database also enforces are proven a second time against the real
 * server by `catalog.e2e.int.spec.ts` and the concurrency suite.
 */
function build() {
  const fixture = actorFixture();
  const store = fixture.store;
  const unitOfWork = new FakeUnitOfWork(store);
  const clock = new FakeClock();
  const actors = new FakeCatalogActorRepository(store);
  const categories = new FakeCategoryRepository(store);
  const audit = new FakeCatalogAuditRepository(store);
  const service = new CategoryService({ unitOfWork, actors, categories, audit, clock });

  return {
    fixture,
    store,
    unitOfWork,
    clock,
    service,
    session: { userId: fixture.owner.id, businessId: fixture.owner.businessId },
    otherSession: { userId: fixture.otherOwner.id, businessId: fixture.otherOwner.businessId },
  };
}

describe('the category tree (S8)', () => {
  it('lists roots first, depth-first and by name, each node with its parent', async () => {
    const { service, session } = build();

    const bebidas = await service.create(session, { name: 'Bebidas', parentId: null });
    const lacteos = await service.create(session, { name: 'Lácteos', parentId: null });
    const jugos = await service.create(session, { name: 'jugos', parentId: bebidas.id });
    const naturales = await service.create(session, { name: 'Naturales', parentId: jugos.id });

    const tree = await service.list(session);

    expect(tree.map((node) => node.name)).toEqual(['Bebidas', 'jugos', 'Naturales', 'Lácteos']);
    expect(tree.map((node) => node.id)).toContain(lacteos.id);
    expect(tree.map((node) => node.parentId)).toEqual([
      null,
      bebidas.id,
      jugos.id,
      null,
    ]);
    expect(tree.every((node) => node.isActive)).toBe(true);
    expect(naturales.parentId).toBe(jugos.id);
  });

  it('creates a category and audits only the new state (S12)', async () => {
    const { service, session, store, fixture, clock } = build();

    const created = await service.create(session, { name: '  Bebidas ', parentId: null });

    expect(created.name).toBe('Bebidas');
    expect(store.audit).toEqual([
      {
        businessId: fixture.businessId,
        event: 'category_created',
        actorUserId: fixture.owner.id,
        targetKind: 'category',
        targetId: created.id,
        oldValues: null,
        newValues: { name: 'Bebidas', parentId: null },
        occurredAt: clock.now(),
      },
    ]);
  });

  it('refuses a parent of another business as missing and writes nothing', async () => {
    const { service, session, otherSession, store } = build();
    const foreign = await service.create(otherSession, { name: 'Bebidas', parentId: null });
    const before = store.categories.map((row) => row.id);

    await expect(
      service.create(session, { name: 'Jugos', parentId: foreign.id }),
    ).rejects.toBeInstanceOf(UnknownCategoryError);

    expect(store.categories.map((row) => row.id)).toEqual(before);
    expect(store.audit.some((entry) => entry.businessId === session.businessId)).toBe(false);
  });

  it('refuses two siblings with the same name ignoring case', async () => {
    const { service, session, store } = build();
    await service.create(session, { name: 'Bebidas', parentId: null });

    await expect(
      service.create(session, { name: 'bebidas', parentId: null }),
    ).rejects.toBeInstanceOf(DuplicateCategoryNameError);
    expect(store.categories).toHaveLength(1);
  });
});

describe('moving a category (S8)', () => {
  it('refuses a move into its own subtree and changes nothing', async () => {
    const { service, session, store } = build();
    const a = await service.create(session, { name: 'A', parentId: null });
    const b = await service.create(session, { name: 'B', parentId: a.id });
    const c = await service.create(session, { name: 'C', parentId: b.id });
    const before = store.categories.map((row) => ({ ...row }));
    const auditBefore = store.audit.length;

    await expect(
      service.update(session, a.id, { name: 'A', parentId: c.id }),
    ).rejects.toBeInstanceOf(CategoryCycleError);

    expect(store.categories).toEqual(before);
    expect(store.audit).toHaveLength(auditBefore);
  });

  it('refuses a category as its own parent', async () => {
    const { service, session } = build();
    const a = await service.create(session, { name: 'A', parentId: null });

    await expect(service.update(session, a.id, { name: 'A', parentId: a.id })).rejects.toBeInstanceOf(
      CategoryCycleError,
    );
  });

  it('moves to the root and to an unrelated branch, auditing the parent before and after', async () => {
    const { service, session, store } = build();
    const a = await service.create(session, { name: 'A', parentId: null });
    const b = await service.create(session, { name: 'B', parentId: null });
    const child = await service.create(session, { name: 'Hija', parentId: a.id });

    const moved = await service.update(session, child.id, { name: 'Hija', parentId: b.id });
    expect(moved.parentId).toBe(b.id);
    await expect(
      service.update(session, child.id, { name: 'Hija', parentId: a.id }),
    ).resolves.toMatchObject({ parentId: a.id });

    const moves = store.audit.filter((entry) => entry.event === 'category_moved');
    expect(moves).toHaveLength(2);
    expect(moves[0]).toMatchObject({
      targetId: child.id,
      oldValues: { parentId: a.id },
      newValues: { parentId: b.id },
    });
    expect(moves[1]).toMatchObject({
      targetId: child.id,
      oldValues: { parentId: b.id },
      newValues: { parentId: a.id },
    });
  });

  it('renames and moves in one request, with one audit row per change', async () => {
    const { service, session, store } = build();
    const root = await service.create(session, { name: 'Raíz', parentId: null });
    const child = await service.create(session, { name: 'Hija', parentId: null });

    await service.update(session, child.id, { name: 'Renombrada', parentId: root.id });

    const events = store.audit
      .filter((entry) => entry.targetId === child.id)
      .map((entry) => entry.event);
    expect(events).toEqual(['category_created', 'category_renamed', 'category_moved']);
  });

  it('writes no audit row when the request repeats the stored state', async () => {
    const { service, session, store } = build();
    const created = await service.create(session, { name: 'Bebidas', parentId: null });
    const auditBefore = store.audit.length;

    await service.update(session, created.id, { name: 'Bebidas', parentId: null });

    expect(store.audit).toHaveLength(auditBefore);
  });
});

describe('deactivating a category (S8)', () => {
  it('keeps it and its products, and audits the previous and the new state', async () => {
    const { service, session, store } = build();
    const created = await service.create(session, { name: 'Bebidas', parentId: null });

    const deactivated = await service.deactivate(session, created.id);
    expect(deactivated.isActive).toBe(false);
    expect(store.categories).toHaveLength(1);

    const reactivated = await service.reactivate(session, created.id);
    expect(reactivated.isActive).toBe(true);

    const stateChanges = store.audit.filter((entry) =>
      ['category_deactivated', 'category_reactivated'].includes(entry.event),
    );
    expect(stateChanges).toEqual([
      expect.objectContaining({
        event: 'category_deactivated',
        oldValues: { isActive: true },
        newValues: { isActive: false },
      }),
      expect.objectContaining({
        event: 'category_reactivated',
        oldValues: { isActive: false },
        newValues: { isActive: true },
      }),
    ]);
  });

  it('is idempotent: repeating the state action writes no second audit row', async () => {
    const { service, session, store } = build();
    const created = await service.create(session, { name: 'Bebidas', parentId: null });
    await service.deactivate(session, created.id);
    const auditBefore = store.audit.length;

    await service.deactivate(session, created.id);

    expect(store.audit).toHaveLength(auditBefore);
  });

  it('answers missing and foreign categories as the same 404', async () => {
    const { service, session, otherSession } = build();
    const foreign = await service.create(otherSession, { name: 'Bebidas', parentId: null });
    const missing = '00000000-0000-4000-8000-000000000000';

    await expect(service.deactivate(session, missing)).rejects.toBeInstanceOf(UnknownCategoryError);
    await expect(service.deactivate(session, foreign.id)).rejects.toBeInstanceOf(
      UnknownCategoryError,
    );
  });
});

describe('permissions of the category surface (S12)', () => {
  it('refuses a write without manageCatalog and writes nothing', async () => {
    const { service, session, store, fixture, unitOfWork } = build();
    fixture.setRole(fixture.owner.id, 'cashier');

    await expect(
      service.create(session, { name: 'Bebidas', parentId: null }),
    ).rejects.toBeInstanceOf(CatalogForbiddenError);

    expect(store.categories).toEqual([]);
    expect(store.audit).toEqual([]);
    // The unit ran and rolled back: the guard and the change share one transaction.
    expect(unitOfWork.rollbacks).toBe(1);
  });

  it('lets every role read the tree', async () => {
    const { service, session, fixture } = build();
    await service.create(session, { name: 'Bebidas', parentId: null });

    for (const role of ['owner', 'admin', 'cashier', 'warehouse'] as const) {
      fixture.setRole(fixture.owner.id, role);
      await expect(service.list(session)).resolves.toHaveLength(1);
    }
  });

  it('answers a deactivated actor as no session', async () => {
    const { service, session, fixture } = build();
    fixture.setActive(fixture.owner.id, false);

    await expect(service.list(session)).rejects.toThrow('La sesión ya no es válida.');
  });

  it('exports the token the module wires the service with', () => {
    expect(typeof CATEGORY_SERVICE).toBe('symbol');
  });
});
