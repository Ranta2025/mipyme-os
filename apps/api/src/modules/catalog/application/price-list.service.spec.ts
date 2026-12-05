import { describe, expect, it } from 'vitest';
import { CATALOG_ERROR_MESSAGES, PRICE_ERROR_MESSAGES } from '@mipyme-os/contracts';
import {
  FakeCatalogActorRepository,
  FakeCatalogAuditRepository,
  FakePriceListRepository,
  FakeClock,
  FakeUnitOfWork,
  actorFixture,
} from '../testing/catalog-fakes.test-support';
import { PriceListService } from './price-list.service';
import { CatalogForbiddenError } from '../domain/catalog-errors';
import {
  DefaultPriceListDeactivationError,
  DuplicatePriceListNameError,
  InactivePriceListCannotBeDefaultError,
  UnknownPriceListError,
} from '../domain/price-errors';

/**
 * The price lists of a business (S15, S35).
 *
 * The rules proven here are the use case's: the first list becomes the default,
 * `make-default` moves the flag in one step, the default list cannot be
 * deactivated, an inactive list cannot become the default, the name is unique
 * ignoring case, and every change appends exactly one audit row while a rejected
 * one appends none and leaves the stored rows untouched (the fake unit of work
 * rolls the unit back like the real one).
 */
const NOW = new Date('2026-12-03T10:00:00.000Z');

function fixture() {
  const actors = actorFixture();
  const store = actors.store;
  const unitOfWork = new FakeUnitOfWork(store);
  const clock = new FakeClock();
  const priceLists = new FakePriceListRepository(store);
  const service = new PriceListService({
    unitOfWork,
    actors: new FakeCatalogActorRepository(store),
    priceLists,
    audit: new FakeCatalogAuditRepository(store),
    clock,
  });
  const session = { userId: actors.owner.id, businessId: actors.businessId };
  return { actors, store, unitOfWork, clock, priceLists, service, session };
}

describe('creating a price list (S35)', () => {
  it('makes the first list of a business the default and the following ones not', async () => {
    const { store, service, session } = fixture();

    const first = await service.create(session, { name: '  Minorista ' });
    expect(first).toMatchObject({ name: 'Minorista', isDefault: true, isActive: true });

    const second = await service.create(session, { name: 'Mayorista' });
    expect(second).toMatchObject({ name: 'Mayorista', isDefault: false, isActive: true });

    expect(store.priceLists.filter((list) => list.isDefault)).toHaveLength(1);
    expect(store.audit).toEqual([
      {
        businessId: session.businessId,
        event: 'price_list_created',
        actorUserId: session.userId,
        targetKind: 'price_list',
        targetId: first.id,
        oldValues: null,
        newValues: { name: 'Minorista', isDefault: true, isActive: true },
        occurredAt: NOW,
      },
      {
        businessId: session.businessId,
        event: 'price_list_created',
        actorUserId: session.userId,
        targetKind: 'price_list',
        targetId: second.id,
        oldValues: null,
        newValues: { name: 'Mayorista', isDefault: false, isActive: true },
        occurredAt: NOW,
      },
    ]);
  });

  it('refuses a name taken ignoring case and stores nothing', async () => {
    const { store, service, session } = fixture();
    await service.create(session, { name: 'Minorista' });
    const before = store.snapshot();

    await expect(service.create(session, { name: ' minorista ' })).rejects.toBeInstanceOf(
      DuplicatePriceListNameError,
    );
    expect((await service.create(session, { name: 'Mayorista' })).name).toBe('Mayorista');
    expect(store.priceLists.filter((list) => list.name !== 'Mayorista')).toEqual(before.priceLists);
    expect(store.audit.filter((entry) => entry.event === 'price_list_created')).toHaveLength(2);
  });

  it('refuses a body without a usable name', async () => {
    const { store, service, session } = fixture();
    const before = store.snapshot();

    await expect(service.create(session, { name: '   ' })).rejects.toThrow(
      /nombre de la lista de precios/u,
    );
    expect(store.priceLists).toEqual(before.priceLists);
    expect(store.audit).toEqual(before.audit);
  });
});

describe('renaming a price list (S35)', () => {
  it('writes the new name and its audit row', async () => {
    const { store, service, session } = fixture();
    const list = await service.create(session, { name: 'Minorista' });

    const renamed = await service.rename(session, list.id, { name: ' Minorista CUP ' });
    expect(renamed).toMatchObject({ id: list.id, name: 'Minorista CUP', isDefault: true });
    expect(store.audit).toContainEqual({
      businessId: session.businessId,
      event: 'price_list_renamed',
      actorUserId: session.userId,
      targetKind: 'price_list',
      targetId: list.id,
      oldValues: { name: 'Minorista' },
      newValues: { name: 'Minorista CUP' },
      occurredAt: NOW,
    });
  });

  it('writes nothing when the name does not change and refuses another list name', async () => {
    const { store, service, session } = fixture();
    const list = await service.create(session, { name: 'Minorista' });
    const other = await service.create(session, { name: 'Mayorista' });
    const before = store.snapshot();

    const same = await service.rename(session, list.id, { name: 'Minorista' });
    expect(same.name).toBe('Minorista');
    expect(store.audit).toEqual(before.audit);

    await expect(service.rename(session, list.id, { name: 'mayorista' })).rejects.toBeInstanceOf(
      DuplicatePriceListNameError,
    );
    expect(store.priceLists).toEqual(before.priceLists);
    expect(store.audit).toEqual(before.audit);
    expect(other.name).toBe('Mayorista');
  });

  it('answers an unknown or foreign list as unknown, changing nothing', async () => {
    const { store, service, session } = fixture();
    await service.create(session, { name: 'Minorista' });
    const before = store.snapshot();

    await expect(service.rename(session, MISSING_ID, { name: 'Otra' })).rejects.toBeInstanceOf(
      UnknownPriceListError,
    );
    await expect(service.get(session, MISSING_ID)).rejects.toBeInstanceOf(UnknownPriceListError);
    await expect(service.deactivate(session, MISSING_ID)).rejects.toBeInstanceOf(
      UnknownPriceListError,
    );
    await expect(service.makeDefault(session, MISSING_ID)).rejects.toBeInstanceOf(
      UnknownPriceListError,
    );
    expect(store.priceLists).toEqual(before.priceLists);
    expect(store.audit).toEqual(before.audit);
  });
});

describe('deactivating and reactivating a price list (S35)', () => {
  it('refuses the default list and keeps it as it was', async () => {
    const { store, service, session } = fixture();
    const list = await service.create(session, { name: 'Minorista' });
    const before = store.snapshot();

    await expect(service.deactivate(session, list.id)).rejects.toBeInstanceOf(
      DefaultPriceListDeactivationError,
    );
    expect(store.priceLists).toEqual(before.priceLists);
    expect(store.audit).toEqual(before.audit);
    expect(PRICE_ERROR_MESSAGES.defaultPriceListCannotBeDeactivated).toMatch(/predeterminada/u);
  });

  it('deactivates and reactivates a non-default list with its audit rows', async () => {
    const { store, service, session } = fixture();
    await service.create(session, { name: 'Minorista' });
    const second = await service.create(session, { name: 'Mayorista' });

    const off = await service.deactivate(session, second.id);
    expect(off.isActive).toBe(false);
    const on = await service.reactivate(session, second.id);
    expect(on.isActive).toBe(true);

    expect(store.audit).toContainEqual({
      businessId: session.businessId,
      event: 'price_list_deactivated',
      actorUserId: session.userId,
      targetKind: 'price_list',
      targetId: second.id,
      oldValues: { isActive: true },
      newValues: { isActive: false },
      occurredAt: NOW,
    });
    expect(store.audit).toContainEqual({
      businessId: session.businessId,
      event: 'price_list_reactivated',
      actorUserId: session.userId,
      targetKind: 'price_list',
      targetId: second.id,
      oldValues: { isActive: false },
      newValues: { isActive: true },
      occurredAt: NOW,
    });

    // Repeating a state action writes nothing: no row, no audit (S35).
    const before = store.snapshot();
    await service.reactivate(session, second.id);
    expect(store.audit).toEqual(before.audit);
  });
});

describe('making a price list the default one (S35)', () => {
  it('moves the flag in one step and audits the change', async () => {
    const { store, service, session } = fixture();
    const first = await service.create(session, { name: 'Minorista' });
    const second = await service.create(session, { name: 'Mayorista' });

    const moved = await service.makeDefault(session, second.id);
    expect(moved).toMatchObject({ id: second.id, isDefault: true });
    expect(store.priceLists.filter((list) => list.isDefault)).toEqual([
      expect.objectContaining({ id: second.id }),
    ]);
    expect(store.priceLists.find((list) => list.id === first.id)?.isDefault).toBe(false);
    expect(store.audit).toContainEqual({
      businessId: session.businessId,
      event: 'price_list_default_changed',
      actorUserId: session.userId,
      targetKind: 'price_list',
      targetId: second.id,
      oldValues: { isDefault: false },
      newValues: { isDefault: true, previousDefaultPriceListId: first.id },
      occurredAt: NOW,
    });

    // Asking for the list that already is the default changes nothing (S35).
    const before = store.snapshot();
    const again = await service.makeDefault(session, second.id);
    expect(again.isDefault).toBe(true);
    expect(store.audit).toEqual(before.audit);
  });

  it('moves the flag back to an earlier list and records which one lost it (S35)', async () => {
    const { store, service, session } = fixture();
    const first = await service.create(session, { name: 'Minorista' });
    const second = await service.create(session, { name: 'Mayorista' });

    await service.makeDefault(session, second.id);
    const back = await service.makeDefault(session, first.id);

    expect(back).toMatchObject({ id: first.id, isDefault: true });
    // Rows in any scan order: exactly one list carries the flag afterwards.
    expect(store.priceLists.filter((list) => list.isDefault)).toEqual([
      expect.objectContaining({ id: first.id }),
    ]);
    expect(store.priceLists.find((list) => list.id === second.id)?.isDefault).toBe(false);
    expect(store.audit).toContainEqual({
      businessId: session.businessId,
      event: 'price_list_default_changed',
      actorUserId: session.userId,
      targetKind: 'price_list',
      targetId: first.id,
      oldValues: { isDefault: false },
      newValues: { isDefault: true, previousDefaultPriceListId: second.id },
      occurredAt: NOW,
    });
    expect(
      store.audit.filter((entry) => entry.event === 'price_list_default_changed'),
    ).toHaveLength(2);
  });

  it('refuses an inactive list and leaves the stored default alone', async () => {
    const { store, service, session } = fixture();
    const first = await service.create(session, { name: 'Minorista' });
    const second = await service.create(session, { name: 'Mayorista' });
    await service.deactivate(session, second.id);
    const before = store.snapshot();

    await expect(service.makeDefault(session, second.id)).rejects.toBeInstanceOf(
      InactivePriceListCannotBeDefaultError,
    );
    expect(store.priceLists).toEqual(before.priceLists);
    expect(store.audit).toEqual(before.audit);
    expect(store.priceLists.find((list) => list.id === first.id)?.isDefault).toBe(true);
  });
});

describe('the reads and the capability of the price lists (S35, S39)', () => {
  it('lists and reads a list for any viewer', async () => {
    const { actors, service, session } = fixture();
    const created = await service.create(session, { name: 'Minorista' });
    actors.setRole(actors.owner.id, 'cashier');

    expect(await service.list(session)).toEqual([created]);
    expect(await service.get(session, created.id)).toEqual(created);
  });

  it('refuses every write to a role without managePrices, changing nothing', async () => {
    const { actors, store, service, session } = fixture();
    const created = await service.create(session, { name: 'Minorista' });
    const second = await service.create(session, { name: 'Mayorista' });
    actors.setRole(actors.owner.id, 'admin');
    const before = store.snapshot();

    const writes = [
      () => service.create(session, { name: 'Otra' }),
      () => service.rename(session, created.id, { name: 'Renombrada' }),
      () => service.deactivate(session, second.id),
      () => service.reactivate(session, second.id),
      () => service.makeDefault(session, second.id),
    ];
    for (const write of writes) {
      await expect(write()).rejects.toBeInstanceOf(CatalogForbiddenError);
    }
    expect(store.priceLists).toEqual(before.priceLists);
    expect(store.audit).toEqual(before.audit);
    expect(CATALOG_ERROR_MESSAGES.forbidden).toMatch(/permiso/u);
  });

  it('answers another business’s list as unknown', async () => {
    const { actors, store, service, session } = fixture();
    const created = await service.create(session, { name: 'Minorista' });
    const foreign = {
      userId: actors.otherOwner.id,
      businessId: actors.otherBusinessId,
    };

    expect(await service.list(foreign)).toEqual([]);
    await expect(service.get(foreign, created.id)).rejects.toBeInstanceOf(UnknownPriceListError);
    await expect(service.rename(foreign, created.id, { name: 'Otra' })).rejects.toBeInstanceOf(
      UnknownPriceListError,
    );
    expect(store.priceLists).toHaveLength(1);
  });
});

const MISSING_ID = '00000000-0000-4000-8000-000000000000';
