import { describe, expect, it } from 'vitest';
import { INVENTORY_ERROR_MESSAGES } from '@mipyme-os/contracts';
import {
  DUPLICATE_WAREHOUSE_NAME,
  FakeBranchRepository,
  FakeClock,
  FakeInventoryActorRepository,
  FakeInventoryAuditRepository,
  FakeUnitOfWork,
  FakeWarehouseRepository,
  actorFixture,
} from '../testing/inventory-fakes.test-support';
import { WarehouseService } from './warehouse.service';
import {
  DefaultWarehouseCannotBeDeactivatedError,
  DuplicateWarehouseNameError,
  InactiveWarehouseCannotBeDefaultError,
  InventoryForbiddenError,
  UnknownBranchError,
  UnknownWarehouseError,
  WarehouseHasStockError,
} from '../domain/inventory-errors';

/**
 * The warehouses of a business (S17).
 *
 * The rules proven here are the use case's: the first warehouse becomes the default,
 * `make-default` moves the flag in one step and records which one lost it, the default
 * warehouse and one with stock cannot be deactivated, an inactive warehouse cannot become
 * the default, the name is unique per branch ignoring case, and every change appends
 * exactly one audit row while a rejected one appends none and leaves the stored rows
 * untouched (the fake unit of work rolls the unit back like the real one).
 */
const NOW = new Date('2026-12-04T10:00:00.000Z');

function fixture() {
  const actors = actorFixture();
  const store = actors.store;
  const unitOfWork = new FakeUnitOfWork(store);
  const clock = new FakeClock(NOW);
  const warehouses = new FakeWarehouseRepository(store);
  const service = new WarehouseService({
    unitOfWork,
    actors: new FakeInventoryActorRepository(store),
    warehouses,
    branches: new FakeBranchRepository(store),
    audit: new FakeInventoryAuditRepository(store),
    clock,
  });
  const session = { userId: actors.owner.id, businessId: actors.businessId };
  return { actors, store, unitOfWork, warehouses, service, session };
}

describe('creating a warehouse (S17)', () => {
  it('makes the first warehouse of a business the default one and the next ones not', async () => {
    const { store, service, session, actors } = fixture();

    const first = await service.create(session, { branchId: actors.branchId, name: '  Central ' });
    expect(first).toMatchObject({
      name: 'Central',
      branchId: actors.branchId,
      isDefault: true,
      isActive: true,
    });

    const second = await service.create(session, { branchId: actors.branchId, name: 'Depósito' });
    expect(second).toMatchObject({ name: 'Depósito', isDefault: false, isActive: true });
    expect(store.warehouses.filter((warehouse) => warehouse.isDefault)).toHaveLength(1);

    expect(store.audit).toEqual([
      {
        businessId: session.businessId,
        event: 'warehouse_created',
        actorUserId: session.userId,
        targetKind: 'warehouse',
        targetId: first.id,
        oldValues: null,
        newValues: { name: 'Central', branchId: actors.branchId, isDefault: true, isActive: true },
        occurredAt: NOW,
      },
      {
        businessId: session.businessId,
        event: 'warehouse_created',
        actorUserId: session.userId,
        targetKind: 'warehouse',
        targetId: second.id,
        oldValues: null,
        newValues: {
          name: 'Depósito',
          branchId: actors.branchId,
          isDefault: false,
          isActive: true,
        },
        occurredAt: NOW,
      },
    ]);
  });

  it('refuses a name taken in the branch ignoring case and stores nothing', async () => {
    const { store, service, session, actors } = fixture();
    await service.create(session, { branchId: actors.branchId, name: 'Central' });
    const before = store.snapshot();

    await expect(
      service.create(session, { branchId: actors.branchId, name: ' central ' }),
    ).rejects.toBeInstanceOf(DuplicateWarehouseNameError);
    await expect(
      service.create(session, { branchId: actors.branchId, name: 'central' }),
    ).rejects.toThrow(DUPLICATE_WAREHOUSE_NAME);
    expect(store.warehouses).toEqual(before.warehouses);
    expect(store.audit).toEqual(before.audit);
  });

  it('refuses a branch that is not a row of the session business (404)', async () => {
    const { store, service, session, actors } = fixture();
    const before = store.snapshot();

    await expect(
      service.create(session, { branchId: actors.otherBusinessId, name: 'Central' }),
    ).rejects.toBeInstanceOf(UnknownBranchError);
    expect(store.warehouses).toEqual(before.warehouses);
    expect(store.audit).toEqual(before.audit);
  });

  it('refuses a body without a usable name', async () => {
    const { store, service, session, actors } = fixture();
    const before = store.snapshot();

    await expect(
      service.create(session, { branchId: actors.branchId, name: '   ' }),
    ).rejects.toThrow(/nombre del almacén/u);
    expect(store.warehouses).toEqual(before.warehouses);
    expect(store.audit).toEqual(before.audit);
  });
});

describe('renaming a warehouse (S17)', () => {
  it('writes the new name and its audit row', async () => {
    const { store, service, session, actors } = fixture();
    const warehouse = await service.create(session, {
      branchId: actors.branchId,
      name: 'Central',
    });

    const renamed = await service.rename(session, warehouse.id, { name: ' Central CUP ' });
    expect(renamed).toMatchObject({ id: warehouse.id, name: 'Central CUP', isDefault: true });
    expect(store.audit).toContainEqual({
      businessId: session.businessId,
      event: 'warehouse_renamed',
      actorUserId: session.userId,
      targetKind: 'warehouse',
      targetId: warehouse.id,
      oldValues: { name: 'Central' },
      newValues: { name: 'Central CUP' },
      occurredAt: NOW,
    });
  });

  it('writes nothing when the name does not change and refuses another warehouse name', async () => {
    const { store, service, session, actors } = fixture();
    const warehouse = await service.create(session, { branchId: actors.branchId, name: 'Central' });
    await service.create(session, { branchId: actors.branchId, name: 'Depósito' });
    const before = store.snapshot();

    const same = await service.rename(session, warehouse.id, { name: 'Central' });
    expect(same.name).toBe('Central');
    expect(store.audit).toEqual(before.audit);

    await expect(
      service.rename(session, warehouse.id, { name: 'depósito' }),
    ).rejects.toBeInstanceOf(DuplicateWarehouseNameError);
    expect(store.audit).toEqual(before.audit);
  });

  it('answers 404 for a warehouse of another business, even with the same shape', async () => {
    const { store, service, session } = fixture();
    const before = store.snapshot();

    await expect(
      service.rename(session, '00000000-0000-4000-8000-000000000000', { name: 'Central' }),
    ).rejects.toBeInstanceOf(UnknownWarehouseError);
    expect(store.audit).toEqual(before.audit);
  });
});

describe('moving the default flag (S17)', () => {
  it('moves the flag in one step and records the warehouse that lost it', async () => {
    const { store, service, session, actors } = fixture();
    const first = await service.create(session, { branchId: actors.branchId, name: 'Central' });
    const second = await service.create(session, { branchId: actors.branchId, name: 'Depósito' });

    const moved = await service.makeDefault(session, second.id);
    expect(moved.isDefault).toBe(true);
    expect(store.warehouses.filter((warehouse) => warehouse.isDefault)).toHaveLength(1);
    expect(store.warehouses.find((warehouse) => warehouse.id === first.id)?.isDefault).toBe(false);

    expect(store.audit).toContainEqual({
      businessId: session.businessId,
      event: 'warehouse_default_changed',
      actorUserId: session.userId,
      targetKind: 'warehouse',
      targetId: second.id,
      oldValues: { isDefault: false },
      newValues: { isDefault: true, previousDefaultWarehouseId: first.id },
      occurredAt: NOW,
    });
  });

  it('refuses an inactive warehouse and writes nothing', async () => {
    const { store, service, session, actors } = fixture();
    const first = await service.create(session, { branchId: actors.branchId, name: 'Central' });
    const second = await service.create(session, { branchId: actors.branchId, name: 'Depósito' });
    await service.deactivate(session, second.id);
    const before = store.snapshot();

    await expect(service.makeDefault(session, second.id)).rejects.toBeInstanceOf(
      InactiveWarehouseCannotBeDefaultError,
    );
    expect(store.warehouses).toEqual(before.warehouses);
    expect(store.audit).toEqual(before.audit);
    expect(store.warehouses.find((w) => w.id === first.id)?.isDefault).toBe(true);
  });

  it('writes nothing when the warehouse is already the default', async () => {
    const { store, service, session, actors } = fixture();
    const first = await service.create(session, { branchId: actors.branchId, name: 'Central' });
    const before = store.snapshot();

    const same = await service.makeDefault(session, first.id);
    expect(same.id).toBe(first.id);
    expect(store.audit).toEqual(before.audit);
  });
});

describe('deactivating and reactivating a warehouse (S17)', () => {
  it('refuses the default warehouse, so the flag moves first', async () => {
    const { store, service, session, actors } = fixture();
    const first = await service.create(session, { branchId: actors.branchId, name: 'Central' });
    const before = store.snapshot();

    await expect(service.deactivate(session, first.id)).rejects.toBeInstanceOf(
      DefaultWarehouseCannotBeDeactivatedError,
    );
    expect(store.warehouses).toEqual(before.warehouses);
    expect(store.audit).toEqual(before.audit);
  });

  it('refuses a warehouse that still holds stock, negative included', async () => {
    const { store, service, session, actors } = fixture();
    const first = await service.create(session, { branchId: actors.branchId, name: 'Central' });
    const second = await service.create(session, { branchId: actors.branchId, name: 'Depósito' });
    store.balances.push({
      id: 'b1',
      businessId: session.businessId,
      warehouseId: second.id,
      productId: 'p1',
      variantId: null,
      quantity: '2.0000',
      updatedAt: NOW,
    });
    store.balances.push({
      id: 'b2',
      businessId: session.businessId,
      warehouseId: first.id,
      productId: 'p1',
      variantId: null,
      quantity: '-1.0000',
      updatedAt: NOW,
    });
    const before = store.snapshot();

    await expect(service.deactivate(session, second.id)).rejects.toBeInstanceOf(
      WarehouseHasStockError,
    );
    await expect(service.deactivate(session, first.id)).rejects.toThrow(/predeterminado/u);
    expect(store.warehouses).toEqual(before.warehouses);
    expect(store.audit).toEqual(before.audit);
  });

  it('deactivates and reactivates an empty warehouse, with one audit row each', async () => {
    const { store, service, session, actors } = fixture();
    await service.create(session, { branchId: actors.branchId, name: 'Central' });
    const second = await service.create(session, { branchId: actors.branchId, name: 'Depósito' });

    const deactivated = await service.deactivate(session, second.id);
    expect(deactivated.isActive).toBe(false);
    const reactivated = await service.reactivate(session, second.id);
    expect(reactivated.isActive).toBe(true);

    expect(store.audit).toContainEqual({
      businessId: session.businessId,
      event: 'warehouse_deactivated',
      actorUserId: session.userId,
      targetKind: 'warehouse',
      targetId: second.id,
      oldValues: { isActive: true },
      newValues: { isActive: false },
      occurredAt: NOW,
    });
    expect(store.audit).toContainEqual({
      businessId: session.businessId,
      event: 'warehouse_reactivated',
      actorUserId: session.userId,
      targetKind: 'warehouse',
      targetId: second.id,
      oldValues: { isActive: false },
      newValues: { isActive: true },
      occurredAt: NOW,
    });
  });

  it('writes nothing when the state does not change', async () => {
    const { store, service, session, actors } = fixture();
    const first = await service.create(session, { branchId: actors.branchId, name: 'Central' });
    const before = store.snapshot();

    await service.reactivate(session, first.id);
    expect(store.audit).toEqual(before.audit);
  });
});

describe('the permissions of the warehouse writes (S24)', () => {
  it('opens the list to every role and refuses a cashier the writes', async () => {
    const { actors, store, service, session } = fixture();
    await service.create(session, { branchId: actors.branchId, name: 'Central' });

    actors.setRole(actors.owner.id, 'cashier');
    const listed = await service.list(session);
    expect(listed.map((warehouse) => warehouse.name)).toEqual(['Central']);

    const before = store.snapshot();
    await expect(
      service.create(session, { branchId: actors.branchId, name: 'Depósito' }),
    ).rejects.toBeInstanceOf(InventoryForbiddenError);
    await expect(service.deactivate(session, 'x')).rejects.toBeInstanceOf(InventoryForbiddenError);
    expect(store.warehouses).toEqual(before.warehouses);
    expect(store.audit).toEqual(before.audit);
  });

  it('lets the warehouse role write and keeps the admin out of nothing it should not do', async () => {
    const { actors, service, session } = fixture();
    for (const role of ['admin', 'warehouse'] as const) {
      actors.setRole(actors.owner.id, role);
      const created = await service.create(session, {
        branchId: actors.branchId,
        name: `Central ${role}`,
      });
      expect(created.name).toBe(`Central ${role}`);
    }

    actors.setRole(actors.owner.id, 'cashier');
    await expect(
      service.create(session, { branchId: actors.branchId, name: 'Depósito' }),
    ).rejects.toThrow(INVENTORY_ERROR_MESSAGES.forbidden);
  });

  it('answers 401 for an inactive user', async () => {
    const { actors, store, service, session } = fixture();
    actors.setActive(actors.owner.id, false);
    const before = store.snapshot();

    await expect(
      service.create(session, { branchId: actors.branchId, name: 'Central' }),
    ).rejects.toThrow(/iniciar sesión/u);
    expect(store.warehouses).toEqual(before.warehouses);
  });
});
