import { describe, expect, it } from 'vitest';
import { INVENTORY_ERROR_MESSAGES } from '@mipyme-os/contracts';
import {
  FakeClock,
  FakeInventoryActorRepository,
  FakeInventoryAuditRepository,
  FakeInventorySettingsRepository,
  FakeUnitOfWork,
  actorFixture,
} from '../testing/inventory-fakes.test-support';
import { InventorySettingsService } from './inventory-settings.service';
import { InventoryForbiddenError } from '../domain/inventory-errors';

/**
 * The inventory settings of a business (S23).
 *
 * The rules proven here are the use case's: a business that never changed the setting
 * reads `false` without a row, the owner's change creates the row and appends the event
 * of the new state, repeating the stored value writes nothing, and an admin or a cashier
 * gets the `403` of the contract with nothing changed.
 */
const NOW = new Date('2026-12-04T10:00:00.000Z');

function fixture() {
  const actors = actorFixture();
  const store = actors.store;
  const service = new InventorySettingsService({
    unitOfWork: new FakeUnitOfWork(store),
    actors: new FakeInventoryActorRepository(store),
    settings: new FakeInventorySettingsRepository(store),
    audit: new FakeInventoryAuditRepository(store),
    clock: new FakeClock(NOW),
  });
  const session = { userId: actors.owner.id, businessId: actors.businessId };
  return { actors, store, service, session };
}

describe('reading the settings (S23)', () => {
  it('answers the default false without creating a row', async () => {
    const { store, service, session } = fixture();

    expect(await service.get(session)).toEqual({ allowNegativeStock: false });
    expect(store.settings).toEqual([]);
  });

  it('lets every role read them', async () => {
    const { actors, service, session } = fixture();
    for (const role of ['admin', 'cashier', 'warehouse'] as const) {
      actors.setRole(actors.owner.id, role);
      expect(await service.get(session)).toEqual({ allowNegativeStock: false });
    }
  });
});

describe('changing the setting (S23)', () => {
  it('creates the row, turns the flag on and writes its audit row', async () => {
    const { store, service, session } = fixture();

    const updated = await service.update(session, { allowNegativeStock: true });
    expect(updated).toEqual({ allowNegativeStock: true });
    expect(store.settings).toEqual([{ businessId: session.businessId, allowNegativeStock: true }]);
    expect(store.audit).toEqual([
      {
        businessId: session.businessId,
        event: 'negative_stock_enabled',
        actorUserId: session.userId,
        targetKind: 'inventory_settings',
        targetId: session.businessId,
        oldValues: { allowNegativeStock: false },
        newValues: { allowNegativeStock: true },
        occurredAt: NOW,
      },
    ]);

    const back = await service.update(session, { allowNegativeStock: false });
    expect(back).toEqual({ allowNegativeStock: false });
    expect(store.audit.at(-1)?.event).toBe('negative_stock_disabled');
  });

  it('writes nothing when the setting already has that value', async () => {
    const { store, service, session } = fixture();
    await service.update(session, { allowNegativeStock: true });
    const before = store.snapshot();

    await service.update(session, { allowNegativeStock: true });
    expect(store.audit).toEqual(before.audit);
    expect(store.settings).toEqual(before.settings);
  });

  it('refuses every role but the owner and changes nothing (S24)', async () => {
    const { actors, store, service, session } = fixture();
    await service.update(session, { allowNegativeStock: true });
    const before = store.snapshot();

    for (const role of ['admin', 'warehouse', 'cashier'] as const) {
      actors.setRole(actors.owner.id, role);
      await expect(service.update(session, { allowNegativeStock: false })).rejects.toBeInstanceOf(
        InventoryForbiddenError,
      );
      await expect(service.update(session, { allowNegativeStock: false })).rejects.toThrow(
        INVENTORY_ERROR_MESSAGES.forbidden,
      );
    }
    expect(store.settings).toEqual(before.settings);
    expect(store.audit).toEqual(before.audit);
  });
});
