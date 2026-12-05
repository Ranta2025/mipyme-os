import type {
  CreatePriceListRequest,
  PriceListSummary,
  RenamePriceListRequest,
} from '@mipyme-os/contracts';
import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { Clock } from '../domain/ports/clock.port';
import type { CatalogActorRepository } from './ports/catalog-actor.repository';
import type { CatalogAuditRepository } from './ports/catalog-audit.repository';
import type { PriceListRepository } from './ports/price-list.repository';
import type { CatalogSession } from './catalog-actor';
import { requireCatalogPriceManager, requireCatalogViewer } from './catalog-actor';
import { toPriceListSummary } from './catalog-views';
import {
  assertPriceListDefaultable,
  assertPriceListDeactivatable,
  assertPriceListName,
} from '../domain/price-list';
import { UnknownPriceListError } from '../domain/price-errors';
import type { PriceList } from '../domain/price-list';

/**
 * The price lists of a business (S15, S35).
 *
 * A list is named, has a default flag and an active state, and is never deleted.
 * The rules the rows decide are the domain's (`assertPriceListName`,
 * `assertPriceListDeactivatable`, `assertPriceListDefaultable`) and the ones the
 * database decides are the indexes of migration 0008; this use case only reads and
 * writes the rows in the order that makes those rules hold under concurrency.
 *
 * Three behaviours of S35 are worth stating:
 *
 * 1. **the first list is the default one.** On an empty business there is no row
 *    to lock, so the creation takes a transaction-scoped advisory lock of the
 *    business (`lockCreateScope`) and then every list row `FOR UPDATE`. Two
 *    parallel creations therefore serialise, the second one sees the first and
 *    does not ask for the default again.
 * 2. **`make-default` moves the flag in one unit.** It locks every list row of the
 *    business in `id` ascending order — so two of them wait in the same order — and
 *    then lets the adapter clear the stored flag and set the new one, in that
 *    order, so the partial unique index never holds two defaults. The audit row of
 *    the target also records which list lost the flag
 *    (`previousDefaultPriceListId`).
 * 3. **the default list cannot be deactivated** and an inactive list cannot become
 *    the default: both are `409` next to the stored state, and the client fixes the
 *    flags first.
 *
 * Every change appends its audit row with the old and the new values in the same
 * unit of work (S16, S39). Repeating the stored state writes nothing at all.
 *
 * Lock order of every price-list write: the actor row (`requireCatalogPriceManager`
 * holds it for the rest of the unit), the advisory lock of a creation, then the
 * list rows in `id` ascending order. A price write adds its own classes after
 * these; see `PriceService`.
 */
export const PRICE_LIST_SERVICE = Symbol('PriceListService');

export interface PriceListServiceDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly actors: CatalogActorRepository;
  readonly priceLists: PriceListRepository;
  readonly audit: CatalogAuditRepository;
  readonly clock: Clock;
}

export class PriceListService {
  constructor(private readonly deps: PriceListServiceDependencies) {}

  /** `GET /catalog/price-lists` (S35): the lists of the session's business. */
  async list(session: CatalogSession): Promise<readonly PriceListSummary[]> {
    return await this.deps.unitOfWork.run(async () => {
      const actor = await requireCatalogViewer(this.deps.actors, session);
      const lists = await this.deps.priceLists.list(actor.businessId);
      return lists.map(toPriceListSummary);
    });
  }

  /** `GET /catalog/price-lists/:priceListId` (S35). */
  async get(session: CatalogSession, priceListId: string): Promise<PriceListSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const actor = await requireCatalogViewer(this.deps.actors, session);
      const list = await this.deps.priceLists.findInBusiness(priceListId, actor.businessId);
      if (list === undefined) {
        throw new UnknownPriceListError();
      }
      return toPriceListSummary(list);
    });
  }

  /** `POST /catalog/price-lists` (S35). */
  async create(session: CatalogSession, input: CreatePriceListRequest): Promise<PriceListSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireCatalogPriceManager(this.deps.actors, session);
      // The name is trimmed and bounded before anything is locked: a name the
      // column would truncate is not worth a lock (S35).
      const name = assertPriceListName(input.name);

      // S35: the FIRST list of a business is the default one. On an empty business
      // there is no row to lock, so the business itself is the lock.
      await this.deps.priceLists.lockCreateScope(actor.businessId);
      const lists = await this.deps.priceLists.lockAllInBusiness(actor.businessId);
      const isDefault = lists.length === 0;

      const created = await this.deps.priceLists.create({
        businessId: actor.businessId,
        name,
        isDefault,
      });
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: 'price_list_created',
        actorUserId: actor.id,
        targetKind: 'price_list',
        targetId: created.id,
        oldValues: null,
        newValues: {
          name: created.name,
          isDefault: created.isDefault,
          isActive: created.isActive,
        },
        occurredAt: now,
      });
      return toPriceListSummary(created);
    });
  }

  /** `PATCH /catalog/price-lists/:priceListId` (S35): only the name moves. */
  async rename(
    session: CatalogSession,
    priceListId: string,
    input: RenamePriceListRequest,
  ): Promise<PriceListSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireCatalogPriceManager(this.deps.actors, session);
      const current = await this.deps.priceLists.lockInBusiness(priceListId, actor.businessId);
      if (current === undefined) {
        throw new UnknownPriceListError();
      }
      const name = assertPriceListName(input.name);
      if (current.name === name) {
        // S35: nothing changed, so nothing is written — not even the trail.
        return toPriceListSummary(current);
      }
      const renamed = await this.deps.priceLists.rename({
        id: current.id,
        businessId: actor.businessId,
        name,
      });
      if (renamed === undefined) {
        throw new UnknownPriceListError();
      }
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: 'price_list_renamed',
        actorUserId: actor.id,
        targetKind: 'price_list',
        targetId: renamed.id,
        oldValues: { name: current.name },
        newValues: { name: renamed.name },
        occurredAt: now,
      });
      return toPriceListSummary(renamed);
    });
  }

  /** `POST /catalog/price-lists/:priceListId/deactivate` (S35): never deleted. */
  async deactivate(session: CatalogSession, priceListId: string): Promise<PriceListSummary> {
    return await this.setActive(session, priceListId, false);
  }

  /** `POST /catalog/price-lists/:priceListId/reactivate` (S35). */
  async reactivate(session: CatalogSession, priceListId: string): Promise<PriceListSummary> {
    return await this.setActive(session, priceListId, true);
  }

  /** `POST /catalog/price-lists/:priceListId/default` (S35). */
  async makeDefault(session: CatalogSession, priceListId: string): Promise<PriceListSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireCatalogPriceManager(this.deps.actors, session);
      // S35, S6: every list row of the business in `id` ascending order. Two
      // parallel `make-default` requests wait for each other here, so the second
      // one reads the flags the first one committed, and the rows they read are the
      // ones the two statements below rewrite.
      const lists = await this.deps.priceLists.lockAllInBusiness(actor.businessId);
      const current = lists.find((list) => list.id === priceListId);
      if (current === undefined) {
        throw new UnknownPriceListError();
      }
      assertPriceListDefaultable(current);
      if (current.isDefault) {
        return toPriceListSummary(current);
      }
      // S35, S39: the list that loses the flag is part of the record of the move.
      const previousDefault = lists.find((list) => list.isDefault && list.id !== current.id);
      const updated = await this.deps.priceLists.makeDefault({
        id: current.id,
        businessId: actor.businessId,
      });
      if (updated === undefined) {
        throw new UnknownPriceListError();
      }
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: 'price_list_default_changed',
        actorUserId: actor.id,
        targetKind: 'price_list',
        targetId: updated.id,
        oldValues: { isDefault: current.isDefault },
        newValues: {
          isDefault: updated.isDefault,
          previousDefaultPriceListId: previousDefault?.id ?? null,
        },
        occurredAt: now,
      });
      return toPriceListSummary(updated);
    });
  }

  private async setActive(
    session: CatalogSession,
    priceListId: string,
    isActive: boolean,
  ): Promise<PriceListSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireCatalogPriceManager(this.deps.actors, session);
      const current = await this.deps.priceLists.lockInBusiness(priceListId, actor.businessId);
      if (current === undefined) {
        throw new UnknownPriceListError();
      }
      if (!isActive) {
        // S35: the default list is the one a request that names none uses.
        assertPriceListDeactivatable(current);
      }
      if (current.isActive === isActive) {
        return toPriceListSummary(current);
      }
      const updated = await this.deps.priceLists.setActive({
        id: current.id,
        businessId: actor.businessId,
        isActive,
      });
      if (updated === undefined) {
        throw new UnknownPriceListError();
      }
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: isActive ? 'price_list_reactivated' : 'price_list_deactivated',
        actorUserId: actor.id,
        targetKind: 'price_list',
        targetId: updated.id,
        oldValues: { isActive: current.isActive },
        newValues: { isActive: updated.isActive },
        occurredAt: now,
      });
      return toPriceListSummary(updated);
    });
  }
}

/** Re-exported for the modules that build the service from its ports. */
export type { PriceList };
