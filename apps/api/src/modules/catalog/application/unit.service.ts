import {
  CATALOG_ERROR_MESSAGES,
  CATALOG_VALIDATION_MESSAGES,
  type CreateUnitConversionRequest,
  type CreateUnitRequest,
  type UnitConversionSummary,
  type UnitSummary,
  type UpdateUnitConversionRequest,
  type UpdateUnitRequest,
} from '@mipyme-os/contracts';
import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { CatalogActorRepository } from './ports/catalog-actor.repository';
import type { CatalogAuditRepository } from './ports/catalog-audit.repository';
import type { UnitRepository } from './ports/unit.repository';
import type { CatalogSession } from './catalog-actor';
import { requireCatalogManager, requireCatalogViewer } from './catalog-actor';
import { toUnitConversionSummary, toUnitSummary } from './catalog-views';
import {
  CatalogValidationError,
  UnknownConversionError,
  UnknownUnitError,
  UnitConversionInUseError,
} from '../domain/catalog-errors';
import { assertUnitName, assertUnitSymbol } from '../domain/catalog-values';
import { assertPositiveFactor, sameDecimal } from '../domain/quantity';
import type { Clock } from '../domain/ports/clock.port';

/**
 * Units and conversions of the session's business (S9).
 *
 * A unit is created, edited, deactivated and reactivated; it is never deleted, and
 * the products that point at it keep working. The factor of a conversion is an
 * exact decimal **string** and greater than zero, normalised by
 * `assertPositiveFactor` before it reaches the column.
 *
 * A conversion that a product's base unit or a barcode already uses cannot change:
 * the catalog has no stock or document yet, so those two references are what "in
 * use" means in this block, and freezing the factor is what keeps a quantity
 * already interpreted under it from being rewritten. After that, a new conversion
 * is added and the old one stays for history — there is no deletion path at all.
 * The pair is locked in `id` ascending order and the writers that create those
 * references lock their unit `share` first, so the check and the change are one
 * step against a reference created by another manager (decisions 0007/0013).
 *
 * Every change appends its audit row in the same unit (S12). The closed set of
 * S12 has no `unit_conversion_updated` event, so a factor change is recorded under
 * `unit_conversion_created` with the previous factor in `oldValues`: the row still
 * says exactly what changed, and no migration of the event check is needed here.
 */
export const UNIT_SERVICE = Symbol('UnitService');

export interface UnitServiceDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly actors: CatalogActorRepository;
  readonly units: UnitRepository;
  readonly audit: CatalogAuditRepository;
  readonly clock: Clock;
}

export class UnitService {
  constructor(private readonly deps: UnitServiceDependencies) {}

  /** `GET /catalog/units` (S9): ordered by name. */
  async list(session: CatalogSession): Promise<readonly UnitSummary[]> {
    return await this.deps.unitOfWork.run(async () => {
      const actor = await requireCatalogViewer(this.deps.actors, session);
      const units = await this.deps.units.list(actor.businessId);
      return units.map(toUnitSummary);
    });
  }

  /** `POST /catalog/units` (S9). */
  async create(session: CatalogSession, input: CreateUnitRequest): Promise<UnitSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireCatalogManager(this.deps.actors, session);
      const created = await this.deps.units.create({
        businessId: actor.businessId,
        name: assertUnitName(input.name),
        symbol: assertUnitSymbol(input.symbol),
      });
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: 'unit_created',
        actorUserId: actor.id,
        targetKind: 'unit',
        targetId: created.id,
        oldValues: null,
        newValues: { name: created.name, symbol: created.symbol },
        occurredAt: now,
      });
      return toUnitSummary(created);
    });
  }

  /** `PATCH /catalog/units/:unitId` (S9): name and symbol, sent whole. */
  async update(
    session: CatalogSession,
    unitId: string,
    input: UpdateUnitRequest,
  ): Promise<UnitSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireCatalogManager(this.deps.actors, session);
      const current = await this.deps.units.findInBusiness(unitId, actor.businessId);
      if (current === undefined) {
        throw new UnknownUnitError();
      }
      const name = assertUnitName(input.name);
      const symbol = assertUnitSymbol(input.symbol);
      if (current.name === name && current.symbol === symbol) {
        return toUnitSummary(current);
      }
      const updated = await this.deps.units.update({
        id: current.id,
        businessId: actor.businessId,
        name,
        symbol,
      });
      if (updated === undefined) {
        throw new UnknownUnitError();
      }
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: 'unit_updated',
        actorUserId: actor.id,
        targetKind: 'unit',
        targetId: updated.id,
        oldValues: { name: current.name, symbol: current.symbol },
        newValues: { name: updated.name, symbol: updated.symbol },
        occurredAt: now,
      });
      return toUnitSummary(updated);
    });
  }

  /** `POST /catalog/units/:unitId/deactivate` (S9): the products keep the unit. */
  async deactivate(session: CatalogSession, unitId: string): Promise<UnitSummary> {
    return await this.setActive(session, unitId, false);
  }

  /** `POST /catalog/units/:unitId/reactivate` (S9). */
  async reactivate(session: CatalogSession, unitId: string): Promise<UnitSummary> {
    return await this.setActive(session, unitId, true);
  }

  /** `GET /catalog/units/:unitId/conversions` (S9). */
  async listConversions(
    session: CatalogSession,
    unitId: string,
  ): Promise<readonly UnitConversionSummary[]> {
    return await this.deps.unitOfWork.run(async () => {
      const actor = await requireCatalogViewer(this.deps.actors, session);
      const unit = await this.deps.units.findInBusiness(unitId, actor.businessId);
      if (unit === undefined) {
        throw new UnknownUnitError();
      }
      const conversions = await this.deps.units.listConversions(actor.businessId, unit.id);
      return conversions.map(toUnitConversionSummary);
    });
  }

  /** `POST /catalog/units/:unitId/conversions` (S9): only adding a pair. */
  async addConversion(
    session: CatalogSession,
    unitId: string,
    input: CreateUnitConversionRequest,
  ): Promise<UnitConversionSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireCatalogManager(this.deps.actors, session);
      if (input.fromUnitId !== unitId) {
        // The path names the origin; a body that disagrees is a malformed request.
        throw new CatalogValidationError(CATALOG_ERROR_MESSAGES.validation, 'fromUnitId');
      }
      const from = await this.deps.units.findInBusiness(unitId, actor.businessId);
      if (from === undefined) {
        throw new UnknownUnitError();
      }
      if (input.toUnitId === from.id) {
        throw new CatalogValidationError(
          CATALOG_VALIDATION_MESSAGES.conversionSameUnit,
          'toUnitId',
        );
      }
      const to = await this.deps.units.findInBusiness(input.toUnitId, actor.businessId);
      if (to === undefined) {
        throw new UnknownUnitError();
      }
      const factor = assertPositiveFactor(input.factor);
      const created = await this.deps.units.createConversion({
        businessId: actor.businessId,
        fromUnitId: from.id,
        toUnitId: to.id,
        factor,
      });
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: 'unit_conversion_created',
        actorUserId: actor.id,
        targetKind: 'unit_conversion',
        targetId: created.id,
        oldValues: null,
        newValues: {
          fromUnitId: created.fromUnitId,
          toUnitId: created.toUnitId,
          factor: created.factor,
        },
        occurredAt: now,
      });
      return toUnitConversionSummary(created);
    });
  }

  /** `PATCH /catalog/units/:unitId/conversions/:conversionId` (S9). */
  async updateConversion(
    session: CatalogSession,
    unitId: string,
    conversionId: string,
    input: UpdateUnitConversionRequest,
  ): Promise<UnitConversionSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireCatalogManager(this.deps.actors, session);
      const conversion = await this.deps.units.findConversionInBusiness(
        conversionId,
        actor.businessId,
      );
      if (conversion === undefined || conversion.fromUnitId !== unitId) {
        throw new UnknownConversionError();
      }
      // The two rows of the pair, in `id` ascending order (decisions 0007/0013):
      // a manager who creates a reference to either unit takes the same rows
      // `share` first, so the in-use check and the write below cannot be split.
      await this.deps.units.lockRows(
        actor.businessId,
        [conversion.fromUnitId, conversion.toUnitId],
        'update',
      );
      // The lock serialises two updates of the same conversion, so the decision
      // uses the committed state, not the one read before waiting.
      const locked = await this.deps.units.findConversionInBusiness(conversionId, actor.businessId);
      if (locked === undefined || locked.fromUnitId !== unitId) {
        throw new UnknownConversionError();
      }
      const factor = assertPositiveFactor(input.factor);
      // The column pads the decimal (`12.00000000`); comparing it as an exact
      // decimal keeps repeating the stored factor a no-op (S9, S12).
      if (sameDecimal(locked.factor, factor)) {
        return toUnitConversionSummary(locked);
      }
      const inUse = await this.deps.units.isConversionInUse(
        actor.businessId,
        locked.fromUnitId,
        locked.toUnitId,
      );
      if (inUse) {
        throw new UnitConversionInUseError();
      }
      const updated = await this.deps.units.updateConversionFactor({
        id: locked.id,
        businessId: actor.businessId,
        factor,
      });
      if (updated === undefined) {
        throw new UnknownConversionError();
      }
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: 'unit_conversion_created',
        actorUserId: actor.id,
        targetKind: 'unit_conversion',
        targetId: updated.id,
        oldValues: { factor: locked.factor },
        newValues: { factor: updated.factor },
        occurredAt: now,
      });
      return toUnitConversionSummary(updated);
    });
  }

  private async setActive(
    session: CatalogSession,
    unitId: string,
    isActive: boolean,
  ): Promise<UnitSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireCatalogManager(this.deps.actors, session);
      const current = await this.deps.units.findInBusiness(unitId, actor.businessId);
      if (current === undefined) {
        throw new UnknownUnitError();
      }
      if (current.isActive === isActive) {
        return toUnitSummary(current);
      }
      const updated = await this.deps.units.setActive({
        id: current.id,
        businessId: actor.businessId,
        isActive,
      });
      if (updated === undefined) {
        throw new UnknownUnitError();
      }
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: isActive ? 'unit_reactivated' : 'unit_deactivated',
        actorUserId: actor.id,
        targetKind: 'unit',
        targetId: updated.id,
        oldValues: { isActive: current.isActive },
        newValues: { isActive: updated.isActive },
        occurredAt: now,
      });
      return toUnitSummary(updated);
    });
  }
}
