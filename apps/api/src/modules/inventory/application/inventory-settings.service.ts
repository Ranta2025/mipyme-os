import type {
  InventorySettingsSummary,
  UpdateInventorySettingsRequest,
} from '@mipyme-os/contracts';
import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { Clock } from '../domain/ports/clock.port';
import type { InventoryActorRepository } from './ports/inventory-actor.repository';
import type { InventoryAuditRepository } from './ports/inventory-audit.repository';
import type { InventorySettingsRepository } from './ports/inventory-settings.repository';
import type { InventorySession } from './inventory-actor';
import { requireInventorySettingsManager, requireInventoryViewer } from './inventory-actor';
import { toInventorySettingsSummary } from './inventory-views';

/**
 * The settings of a business (S23).
 *
 * One row per business, created lazily with `allow_negative_stock` `false`: reading
 * the settings of a business that never changed them answers the default, and the
 * first change creates the row. Reading needs `viewInventory` — the panel shows
 * whether negatives are allowed next to the stock — and changing it needs
 * `manageInventorySettings`, which only the owner carries, so an `admin` gets the
 * `403` of the contract and nothing changes.
 *
 * A change appends `negative_stock_enabled` or `negative_stock_disabled` with the old
 * and the new value in the same unit of work (S22, S23), and repeating the stored
 * value writes nothing at all.
 *
 * Lock order: the actor row (`requireInventorySettingsManager`), then the settings row
 * `FOR UPDATE`.
 */
export const INVENTORY_SETTINGS_SERVICE = Symbol('InventorySettingsService');

export interface InventorySettingsServiceDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly actors: InventoryActorRepository;
  readonly settings: InventorySettingsRepository;
  readonly audit: InventoryAuditRepository;
  readonly clock: Clock;
}

export class InventorySettingsService {
  constructor(private readonly deps: InventorySettingsServiceDependencies) {}

  /** `GET /inventory/settings` (S23): the default `false` until the owner changes it. */
  async get(session: InventorySession): Promise<InventorySettingsSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const actor = await requireInventoryViewer(this.deps.actors, session);
      const settings = await this.deps.settings.find(actor.businessId);
      return toInventorySettingsSummary(settings);
    });
  }

  /** `PUT /inventory/settings` (S23): the owner alone, audited. */
  async update(
    session: InventorySession,
    input: UpdateInventorySettingsRequest,
  ): Promise<InventorySettingsSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireInventorySettingsManager(this.deps.actors, session);
      const current = await this.deps.settings.lockOrCreate(actor.businessId);
      if (current.allowNegativeStock === input.allowNegativeStock) {
        // Nothing changed, so nothing is written — not even the trail.
        return toInventorySettingsSummary(current);
      }
      const updated = await this.deps.settings.set({
        businessId: actor.businessId,
        allowNegativeStock: input.allowNegativeStock,
      });
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: updated.allowNegativeStock ? 'negative_stock_enabled' : 'negative_stock_disabled',
        actorUserId: actor.id,
        targetKind: 'inventory_settings',
        targetId: actor.businessId,
        oldValues: { allowNegativeStock: current.allowNegativeStock },
        newValues: { allowNegativeStock: updated.allowNegativeStock },
        occurredAt: now,
      });
      return toInventorySettingsSummary(updated);
    });
  }
}
