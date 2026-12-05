import type {
  CreateWarehouseRequest,
  RenameWarehouseRequest,
  WarehouseSummary,
} from '@mipyme-os/contracts';
import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { Clock } from '../domain/ports/clock.port';
import type { BranchRepository } from './ports/branch.repository';
import type { InventoryActorRepository } from './ports/inventory-actor.repository';
import type { InventoryAuditRepository } from './ports/inventory-audit.repository';
import type { WarehouseRepository } from './ports/warehouse.repository';
import type { InventorySession } from './inventory-actor';
import { requireInventoryManager, requireInventoryViewer } from './inventory-actor';
import { toWarehouseSummary } from './inventory-views';
import {
  assertWarehouseDefaultable,
  assertWarehouseDeactivatable,
  assertWarehouseName,
} from '../domain/warehouse';
import { UnknownBranchError, UnknownWarehouseError } from '../domain/inventory-errors';

/**
 * The warehouses of a business (S17).
 *
 * A warehouse belongs to a branch, has a name unique per branch ignoring case and is
 * never deleted: it is deactivated and reactivated. The rules the rows decide are the
 * domain's (`assertWarehouseName`, `assertWarehouseDeactivatable`,
 * `assertWarehouseDefaultable`) and the ones the database decides are the indexes of
 * migration 0009; this use case only reads and writes the rows in the order that makes
 * those rules hold under concurrency.
 *
 * Three behaviours of S17 are worth stating:
 *
 * 1. **the first warehouse of a business is the default one.** On an empty business
 *    there is no row to lock, so the creation takes a transaction-scoped advisory lock
 *    of the business (`lockCreateScope`) and then every warehouse row `FOR UPDATE`.
 *    Two parallel creations therefore serialise, the second one sees the first and
 *    does not ask for the default flag again.
 * 2. **`make-default` moves the flag in one unit.** It locks every warehouse row of
 *    the business in `id` ascending order — so two of them wait in the same order — and
 *    then lets the adapter clear the stored flag and set the new one, in that order, so
 *    the partial unique index never holds two defaults. The audit row of the target also
 *    records which warehouse lost the flag (`previousDefaultWarehouseId`).
 * 3. **the default warehouse cannot be deactivated** and an inactive warehouse cannot
 *    become the default: both are `409` next to the stored state, and the client moves
 *    the flag first. A warehouse that still holds stock cannot be deactivated either.
 *
 * Every change appends its audit row with the old and the new values in the same unit
 * of work (S22). Repeating the stored state writes nothing at all.
 *
 * Lock order of every warehouse write: the actor row (`requireInventoryManager` holds
 * it for the rest of the unit), the advisory lock of a creation, then the warehouse
 * rows in `id` ascending order.
 */
export const WAREHOUSE_SERVICE = Symbol('WarehouseService');

export interface WarehouseServiceDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly actors: InventoryActorRepository;
  readonly warehouses: WarehouseRepository;
  readonly branches: BranchRepository;
  readonly audit: InventoryAuditRepository;
  readonly clock: Clock;
}

export class WarehouseService {
  constructor(private readonly deps: WarehouseServiceDependencies) {}

  /** `GET /inventory/warehouses` (S17): the warehouses of the session's business. */
  async list(session: InventorySession): Promise<readonly WarehouseSummary[]> {
    return await this.deps.unitOfWork.run(async () => {
      const actor = await requireInventoryViewer(this.deps.actors, session);
      const warehouses = await this.deps.warehouses.list(actor.businessId);
      return warehouses.map(toWarehouseSummary);
    });
  }

  /** `POST /inventory/warehouses` (S17). */
  async create(
    session: InventorySession,
    input: CreateWarehouseRequest,
  ): Promise<WarehouseSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireInventoryManager(this.deps.actors, session);
      // The name and the branch are checked before anything is locked: a body the
      // column would truncate, or a branch of another business, is not worth a lock.
      const name = assertWarehouseName(input.name);
      const branch = await this.deps.branches.findInBusiness(input.branchId, actor.businessId);
      if (branch === undefined) {
        throw new UnknownBranchError();
      }

      // S17: the FIRST warehouse of a business is the default one. On an empty
      // business there is no row to lock, so the business itself is the lock.
      await this.deps.warehouses.lockCreateScope(actor.businessId);
      const warehouses = await this.deps.warehouses.lockAllInBusiness(actor.businessId);
      const isDefault = warehouses.length === 0;

      const created = await this.deps.warehouses.create({
        businessId: actor.businessId,
        branchId: branch.id,
        name,
        isDefault,
      });
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: 'warehouse_created',
        actorUserId: actor.id,
        targetKind: 'warehouse',
        targetId: created.id,
        oldValues: null,
        newValues: {
          name: created.name,
          branchId: created.branchId,
          isDefault: created.isDefault,
          isActive: created.isActive,
        },
        occurredAt: now,
      });
      return toWarehouseSummary(created);
    });
  }

  /** `PATCH /inventory/warehouses/:warehouseId` (S17): only the name moves. */
  async rename(
    session: InventorySession,
    warehouseId: string,
    input: RenameWarehouseRequest,
  ): Promise<WarehouseSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireInventoryManager(this.deps.actors, session);
      const current = await this.deps.warehouses.lockInBusiness(warehouseId, actor.businessId);
      if (current === undefined) {
        throw new UnknownWarehouseError();
      }
      const name = assertWarehouseName(input.name);
      if (current.name === name) {
        // Nothing changed, so nothing is written — not even the trail.
        return toWarehouseSummary(current);
      }
      const renamed = await this.deps.warehouses.rename({
        id: current.id,
        businessId: actor.businessId,
        name,
      });
      if (renamed === undefined) {
        throw new UnknownWarehouseError();
      }
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: 'warehouse_renamed',
        actorUserId: actor.id,
        targetKind: 'warehouse',
        targetId: renamed.id,
        oldValues: { name: current.name },
        newValues: { name: renamed.name },
        occurredAt: now,
      });
      return toWarehouseSummary(renamed);
    });
  }

  /** `POST /inventory/warehouses/:warehouseId/default` (S17). */
  async makeDefault(session: InventorySession, warehouseId: string): Promise<WarehouseSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireInventoryManager(this.deps.actors, session);
      // S17, S20: every warehouse row of the business in `id` ascending order. Two
      // parallel `make-default` requests wait for each other here, so the second one
      // reads the flags the first one committed.
      const warehouses = await this.deps.warehouses.lockAllInBusiness(actor.businessId);
      const current = warehouses.find((warehouse) => warehouse.id === warehouseId);
      if (current === undefined) {
        throw new UnknownWarehouseError();
      }
      assertWarehouseDefaultable(current);
      if (current.isDefault) {
        return toWarehouseSummary(current);
      }
      const previousDefault = warehouses.find(
        (warehouse) => warehouse.isDefault && warehouse.id !== current.id,
      );
      const updated = await this.deps.warehouses.makeDefault({
        id: current.id,
        businessId: actor.businessId,
      });
      if (updated === undefined) {
        throw new UnknownWarehouseError();
      }
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: 'warehouse_default_changed',
        actorUserId: actor.id,
        targetKind: 'warehouse',
        targetId: updated.id,
        oldValues: { isDefault: current.isDefault },
        newValues: {
          isDefault: updated.isDefault,
          previousDefaultWarehouseId: previousDefault?.id ?? null,
        },
        occurredAt: now,
      });
      return toWarehouseSummary(updated);
    });
  }

  /** `POST /inventory/warehouses/:warehouseId/deactivate` (S17): never deleted. */
  async deactivate(session: InventorySession, warehouseId: string): Promise<WarehouseSummary> {
    return await this.setActive(session, warehouseId, false);
  }

  /** `POST /inventory/warehouses/:warehouseId/reactivate` (S17). */
  async reactivate(session: InventorySession, warehouseId: string): Promise<WarehouseSummary> {
    return await this.setActive(session, warehouseId, true);
  }

  private async setActive(
    session: InventorySession,
    warehouseId: string,
    isActive: boolean,
  ): Promise<WarehouseSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireInventoryManager(this.deps.actors, session);
      const current = await this.deps.warehouses.lockInBusiness(warehouseId, actor.businessId);
      if (current === undefined) {
        throw new UnknownWarehouseError();
      }
      if (!isActive) {
        // S17: the default warehouse is the one a request that names none uses, and a
        // warehouse that still holds stock cannot be hidden.
        const stock = await this.deps.warehouses.findNonZeroStock(current.id, actor.businessId);
        assertWarehouseDeactivatable(current, stock);
      }
      if (current.isActive === isActive) {
        return toWarehouseSummary(current);
      }
      const updated = await this.deps.warehouses.setActive({
        id: current.id,
        businessId: actor.businessId,
        isActive,
      });
      if (updated === undefined) {
        throw new UnknownWarehouseError();
      }
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: isActive ? 'warehouse_reactivated' : 'warehouse_deactivated',
        actorUserId: actor.id,
        targetKind: 'warehouse',
        targetId: updated.id,
        oldValues: { isActive: current.isActive },
        newValues: { isActive: updated.isActive },
        occurredAt: now,
      });
      return toWarehouseSummary(updated);
    });
  }
}
