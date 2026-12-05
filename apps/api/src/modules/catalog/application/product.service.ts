import {
  CATALOG_VALIDATION_MESSAGES,
  type CreateProductRequest,
  type ProductListResponse,
  type ProductSummary,
  type UpdateProductRequest,
} from '@mipyme-os/contracts';
import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { CatalogActorRepository } from './ports/catalog-actor.repository';
import type { CatalogAuditRepository } from './ports/catalog-audit.repository';
import type { CategoryRepository } from './ports/category.repository';
import type { ComboRepository } from './ports/combo.repository';
import type { ProductRepository, ProductWithUnit } from './ports/product.repository';
import type { ProductStockUsage } from './ports/product-stock-usage.port';
import type { UnitLockStrength, UnitRepository } from './ports/unit.repository';
import type { CatalogSession } from './catalog-actor';
import { requireCatalogManager, requireCatalogViewer } from './catalog-actor';
import { toProductSummary } from './catalog-views';
import {
  CatalogValidationError,
  FractionalComboQuantityError,
  ProductHasStockError,
  UnknownCategoryError,
  UnknownProductError,
  UnknownUnitError,
} from '../domain/catalog-errors';
import { assertProductName, assertProductSku } from '../domain/catalog-values';
import { isCatalogProductType } from '../domain/catalog-types';
import {
  assertProductTypeUnchanged,
  assertTrackingModeForProductKind,
} from '../domain/product-type';
import { encodeProductCursor } from '../domain/product-cursor';
import type { Product, ProductType, TrackingMode } from '../domain/catalog-types';
import type { Clock } from '../domain/ports/clock.port';

/**
 * Products of the session's business (S10).
 *
 * A product is never deleted: it is deactivated and can come back, and the unique
 * SKU index keeps the code of a deactivated product taken so it cannot be handed
 * to a second product by accident. The base unit is the unit its stock is counted
 * in, so every quantity of the product is stored in it (S9).
 *
 * The list is a bounded keyset page ordered by name ignoring case; the interface
 * caps the page at the contract's maximum, so asking for more rows never turns
 * into an unbounded read. The cursor is opaque and comes back unchanged.
 *
 * Every change appends its audit row with only the fields that changed, in the
 * same unit of work as the change (S12). Repeating the stored state is not a
 * change and writes nothing.
 *
 * A product that **stops being sold by weight** is refused while a combo holds a
 * fractional quantity of it (S32): the stored component would be illegal, so the
 * combo list goes first, exactly like the first-variant rules of S31/S32.
 *
 * Once the product holds stock, S23 freezes the base unit and the weight rule: its
 * quantities are stored in the base unit (S9) and a decimal quantity is only legal
 * while it is sold by weight (S10), so either change would reinterpret the movements
 * already recorded. The question is answered by the inventory module through the
 * `ProductStockUsage` port, which this module declares and never imports from. When
 * both changes arrive together, the base unit is the one the refusal names.
 *
 * The guard is only as good as the row it runs under, so the edit takes its writes in
 * one fixed order: the actor row, the **product row `update`** (and only then the
 * question of S23), the units and the combo components it may need. A stock movement
 * takes the product row `share` before it validates its own lines and holds it until it
 * commits (see `stock-document.service.ts`), so a first movement and this edit serialise
 * on the product: whichever comes second sees what the first committed.
 *
 * The kind of product is checked again here even though the interface validates
 * it, and it is the kind stored at creation, never a later edit: S14 chooses it
 * once, so `assertProductTypeUnchanged` turns an edit that names another one into
 * the `409` of the contract. A service and a combo have no stock, so
 * `assertTrackingModeForProductKind` keeps their tracking mode at `none` even when
 * a future request (I1/I2) starts sending the field (S29, S32).
 */
export const PRODUCT_SERVICE = Symbol('ProductService');

/** The body of a create plus the reserved tracking mode I1/I2 will send (S29). */
export interface CreateProductInput extends CreateProductRequest {
  /** Absent means `none`; the guard refuses a mode the kind cannot have. */
  readonly trackingMode?: TrackingMode;
}

/**
 * The body of an edit. `type` is not part of `UpdateProductRequest`: the contract
 * never sends it, and a body that names one is read only so the change can be
 * refused with the `409` of S14 instead of silently ignored.
 */
export interface UpdateProductInput extends UpdateProductRequest {
  readonly type?: ProductType;
}

export interface ProductServiceDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly actors: CatalogActorRepository;
  readonly products: ProductRepository;
  readonly categories: CategoryRepository;
  readonly units: UnitRepository;
  readonly combos: ComboRepository;
  /**
   * Whether the product already holds stock (S23). The inventory module implements the
   * port and provides the token; nothing of the inventory is imported here.
   */
  readonly stockUsage: ProductStockUsage;
  readonly audit: CatalogAuditRepository;
  readonly clock: Clock;
}

export interface ProductListQuery {
  readonly limit: number;
  readonly cursor?: { readonly name: string; readonly id: string };
}

export class ProductService {
  constructor(private readonly deps: ProductServiceDependencies) {}

  /** `GET /catalog/products`: ordered by name, bounded page (S10). */
  async list(session: CatalogSession, query: ProductListQuery): Promise<ProductListResponse> {
    return await this.deps.unitOfWork.run(async () => {
      const actor = await requireCatalogViewer(this.deps.actors, session);
      const page = await this.deps.products.list(actor.businessId, query);
      return {
        products: page.products.map(toProductSummary),
        nextCursor: page.nextCursor === null ? null : encodeProductCursor(page.nextCursor),
      };
    });
  }

  /** `GET /catalog/products/:productId` (S10). */
  async get(session: CatalogSession, productId: string): Promise<ProductSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const actor = await requireCatalogViewer(this.deps.actors, session);
      const found = await this.deps.products.findInBusiness(productId, actor.businessId);
      if (found === undefined) {
        throw new UnknownProductError();
      }
      return toProductSummary(found);
    });
  }

  /** `POST /catalog/products` (S10, S14). */
  async create(session: CatalogSession, input: CreateProductInput): Promise<ProductSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireCatalogManager(this.deps.actors, session);
      if (!isCatalogProductType(input.type)) {
        throw new CatalogValidationError(CATALOG_VALIDATION_MESSAGES.productTypeInvalid, 'type');
      }
      const trackingMode = input.trackingMode ?? 'none';
      // S29, S32: a service and a combo are always `none`.
      assertTrackingModeForProductKind({ type: input.type, trackingMode });
      const sku = assertProductSku(input.sku);
      const name = assertProductName(input.name);
      const categoryId = await this.requireCategory(input.categoryId, actor.businessId);
      const baseUnitId = await this.requireUnit(input.baseUnitId, actor.businessId, 'share');

      const created = await this.deps.products.create({
        businessId: actor.businessId,
        sku,
        name,
        categoryId,
        baseUnitId,
        type: input.type,
        trackingMode,
        soldByWeight: input.soldByWeight,
      });
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: 'product_created',
        actorUserId: actor.id,
        targetKind: 'product',
        targetId: created.product.id,
        oldValues: null,
        newValues: {
          sku: created.product.sku,
          name: created.product.name,
          categoryId: created.product.categoryId,
          baseUnitId: created.product.baseUnitId,
          type: created.product.type,
          trackingMode: created.product.trackingMode,
          soldByWeight: created.product.soldByWeight,
        },
        occurredAt: now,
      });
      return toProductSummary(created);
    });
  }

  /** `PATCH /catalog/products/:productId` (S10): the editable fields, sent whole. */
  async update(
    session: CatalogSession,
    productId: string,
    input: UpdateProductInput,
  ): Promise<ProductSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireCatalogManager(this.deps.actors, session);
      const current = await this.deps.products.lockInBusiness(productId, actor.businessId);
      if (current === undefined) {
        throw new UnknownProductError();
      }
      // S14: the kind is chosen at creation; an edit that names another one is a
      // conflict with the stored row, and nothing is written.
      assertProductTypeUnchanged({ stored: current.product.type, requested: input.type });
      const sku = assertProductSku(input.sku);
      const name = assertProductName(input.name);
      const categoryId = await this.requireCategory(input.categoryId, actor.businessId);
      const baseUnitId = await this.requireUnit(input.baseUnitId, actor.businessId, 'share');

      const changes = changedFields(current.product, {
        sku,
        name,
        categoryId,
        baseUnitId,
        soldByWeight: input.soldByWeight,
      });
      if (changes === undefined) {
        return toProductSummary(current);
      }
      // S23: stock freezes the base unit and the weight rule of the product. The
      // inventory module answers inside this unit of work, so the movements it sees are
      // the ones this transaction commits with; the product row is already held `update`
      // (a stock movement takes it `share` and holds it until it commits), so a first
      // receipt and this edit cannot both pass: one of them waits and then sees the
      // other's rows.
      const changesBaseUnit = current.product.baseUnitId !== baseUnitId;
      const stopsSellingByWeight = current.product.soldByWeight && !input.soldByWeight;
      if (changesBaseUnit || stopsSellingByWeight) {
        if (await this.deps.stockUsage.hasStockActivity(actor.businessId, current.product.id)) {
          throw new ProductHasStockError(changesBaseUnit ? 'baseUnitId' : 'soldByWeight');
        }
      }
      // S32, S10: a product sold by weight accepts decimal quantities, so stopping
      // would leave a stored combo component that the catalog refuses. The product
      // row is already held `update`; the component rows are taken after it, in
      // `id` order, so a simultaneous replacement of that list waits or is seen.
      if (current.product.soldByWeight && !input.soldByWeight) {
        if (
          await this.deps.combos.lockFractionalQuantityForProduct(
            actor.businessId,
            current.product.id,
          )
        ) {
          throw new FractionalComboQuantityError();
        }
      }

      const updated = await this.deps.products.update({
        id: current.product.id,
        businessId: actor.businessId,
        sku,
        name,
        categoryId,
        baseUnitId,
        soldByWeight: input.soldByWeight,
      });
      if (updated === undefined) {
        throw new UnknownProductError();
      }
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: 'product_updated',
        actorUserId: actor.id,
        targetKind: 'product',
        targetId: updated.product.id,
        oldValues: changes.oldValues,
        newValues: changes.newValues,
        occurredAt: now,
      });
      return toProductSummary(updated);
    });
  }

  /** `POST /catalog/products/:productId/deactivate`: never deleted (S10). */
  async deactivate(session: CatalogSession, productId: string): Promise<ProductSummary> {
    return await this.setActive(session, productId, false);
  }

  /** `POST /catalog/products/:productId/reactivate` (S10). */
  async reactivate(session: CatalogSession, productId: string): Promise<ProductSummary> {
    return await this.setActive(session, productId, true);
  }

  private async setActive(
    session: CatalogSession,
    productId: string,
    isActive: boolean,
  ): Promise<ProductSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireCatalogManager(this.deps.actors, session);
      const current = await this.deps.products.lockInBusiness(productId, actor.businessId);
      if (current === undefined) {
        throw new UnknownProductError();
      }
      if (current.product.isActive === isActive) {
        return toProductSummary(current);
      }
      const updated = await this.deps.products.setActive({
        id: current.product.id,
        businessId: actor.businessId,
        isActive,
      });
      if (updated === undefined) {
        throw new UnknownProductError();
      }
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: isActive ? 'product_reactivated' : 'product_deactivated',
        actorUserId: actor.id,
        targetKind: 'product',
        targetId: updated.product.id,
        oldValues: { isActive: current.product.isActive },
        newValues: { isActive: updated.product.isActive },
        occurredAt: now,
      });
      return toProductSummary(updated);
    });
  }

  /** A category reference of the body, inside the session's business (S8, S10). */
  private async requireCategory(
    categoryId: string | null,
    businessId: string,
  ): Promise<string | null> {
    if (categoryId === null) {
      return null;
    }
    const category = await this.deps.categories.findInBusiness(categoryId, businessId);
    if (category === undefined) {
      throw new UnknownCategoryError();
    }
    return category.id;
  }

  /**
   * The base unit of the product, inside the session's business (S9, S10).
   *
   * A write takes the row `share` before the product row is written: a factor
   * update takes the same rows `update` first, so the factor cannot change after
   * this product's base unit is already committed (S9, decisions 0007/0013).
   */
  private async requireUnit(
    unitId: string,
    businessId: string,
    strength: UnitLockStrength,
  ): Promise<string> {
    const units = await this.deps.units.lockRows(businessId, [unitId], strength);
    const unit = units[0];
    if (unit === undefined) {
      throw new UnknownUnitError();
    }
    return unit.id;
  }
}

interface ChangedFields {
  readonly oldValues: Readonly<Record<string, string | boolean | null>>;
  readonly newValues: Readonly<Record<string, string | boolean | null>>;
}

/**
 * The fields an edit changes, or `undefined` when it changes nothing: only those
 * differences are what the audit row keeps, so the trail says what moved instead
 * of repeating the whole row (S12).
 */
function changedFields(
  current: Product,
  next: {
    readonly sku: string;
    readonly name: string;
    readonly categoryId: string | null;
    readonly baseUnitId: string;
    readonly soldByWeight: boolean;
  },
): ChangedFields | undefined {
  const oldValues: Record<string, string | boolean | null> = {};
  const newValues: Record<string, string | boolean | null> = {};

  if (current.sku !== next.sku) {
    oldValues['sku'] = current.sku;
    newValues['sku'] = next.sku;
  }
  if (current.name !== next.name) {
    oldValues['name'] = current.name;
    newValues['name'] = next.name;
  }
  if (current.categoryId !== next.categoryId) {
    oldValues['categoryId'] = current.categoryId;
    newValues['categoryId'] = next.categoryId;
  }
  if (current.baseUnitId !== next.baseUnitId) {
    oldValues['baseUnitId'] = current.baseUnitId;
    newValues['baseUnitId'] = next.baseUnitId;
  }
  if (current.soldByWeight !== next.soldByWeight) {
    oldValues['soldByWeight'] = current.soldByWeight;
    newValues['soldByWeight'] = next.soldByWeight;
  }

  if (Object.keys(oldValues).length === 0) {
    return undefined;
  }
  return { oldValues, newValues };
}

/** Keeps the type of the repository row visible to the reader of this file. */
export type { ProductWithUnit };
