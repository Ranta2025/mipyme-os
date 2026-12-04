import type {
  CreateVariantRequest,
  UpdateVariantRequest,
  VariantSummary,
} from '@mipyme-os/contracts';
import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { CatalogActorRepository } from './ports/catalog-actor.repository';
import type { CatalogAuditRepository } from './ports/catalog-audit.repository';
import type { BarcodeRepository } from './ports/barcode.repository';
import type { ComboRepository } from './ports/combo.repository';
import type { ProductRepository } from './ports/product.repository';
import type { VariantRepository } from './ports/variant.repository';
import type { CatalogSession } from './catalog-actor';
import { requireCatalogManager, requireCatalogViewer } from './catalog-actor';
import { toVariantSummary } from './catalog-views';
import {
  UnknownProductError,
  UnknownVariantError,
  VariantlessBarcodeError,
  VariantlessComboComponentError,
} from '../domain/catalog-errors';
import {
  assertVariantName,
  assertVariantSku,
  assertVariantsAllowed,
  normalizeVariantAttributes,
  variantAttributesKey,
  variantAttributesText,
  type VariantAttributes,
} from '../domain/variant';
import type { Variant } from '../domain/catalog-types';
import type { Clock } from '../domain/ports/clock.port';

/**
 * Variants of a stockable product (S30, S33).
 *
 * A variant is identified inside its product by its attribute combination, which
 * is unique per product ignoring case and the order of the keys. The canonical
 * key is computed here and the unique index of the product compares it, so two
 * parallel creations of the same combination leave exactly one winner and the
 * loser answers the `409` of the contract.
 *
 * Its SKU shares **one namespace** with the products of the business (S30): the
 * trigger of migration 0007 raises the same `23505` a unique index would, and the
 * adapter turns both into `DuplicateSkuError`.
 *
 * Only a stockable product has variants (`assertVariantsAllowed`), and the product
 * row is taken before the variant is written, so a service or a combo cannot
 * receive one even under a concurrent request. A variant is never deleted: it is
 * deactivated and reactivated, and a deactivated product keeps its variants.
 *
 * The **first** variant is refused while a stored row would become illegal: an
 * active code that names no variant (S31) or a combo component that names the
 * product alone (S32). Both are the promise of decision 0014, and the client fixes
 * the stored row first.
 *
 * Every change appends its audit row with the fields that moved, in the same unit
 * of work as the change (S12, S33). The attribute map travels as its JSON text,
 * because an audit value is a string or a boolean, never an object.
 */
export const VARIANT_SERVICE = Symbol('VariantService');

export interface VariantServiceDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly actors: CatalogActorRepository;
  readonly products: ProductRepository;
  readonly variants: VariantRepository;
  readonly barcodes: BarcodeRepository;
  readonly combos: ComboRepository;
  readonly audit: CatalogAuditRepository;
  readonly clock: Clock;
}

export class VariantService {
  constructor(private readonly deps: VariantServiceDependencies) {}

  /** `GET /catalog/products/:productId/variants` (S30). */
  async list(session: CatalogSession, productId: string): Promise<readonly VariantSummary[]> {
    return await this.deps.unitOfWork.run(async () => {
      const actor = await requireCatalogViewer(this.deps.actors, session);
      const product = await this.deps.products.findInBusiness(productId, actor.businessId);
      if (product === undefined) {
        throw new UnknownProductError();
      }
      // A deactivated product keeps its variants, and they stay readable (S33).
      const variants = await this.deps.variants.listForProduct(
        actor.businessId,
        product.product.id,
      );
      return variants.map(toVariantSummary);
    });
  }

  /** `POST /catalog/products/:productId/variants` (S30). */
  async create(
    session: CatalogSession,
    productId: string,
    input: CreateVariantRequest,
  ): Promise<VariantSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireCatalogManager(this.deps.actors, session);
      const product = await this.deps.products.lockInBusiness(productId, actor.businessId);
      if (product === undefined) {
        throw new UnknownProductError();
      }
      assertVariantsAllowed(product.product);
      // S31, S32 and decision 0014: the first variant decides the shape of what
      // already points at the product, so it is refused while a stored row would
      // become illegal — a code without a variant or a component without one. The
      // product row is held `update`, so the barcode writer cannot commit in
      // between (it takes the same row `share` before counting variants).
      const productHasVariants =
        (await this.deps.variants.countForProduct(actor.businessId, product.product.id)) > 0;
      if (!productHasVariants) {
        if (
          (await this.deps.barcodes.countActiveWithoutVariant(
            actor.businessId,
            product.product.id,
          )) > 0
        ) {
          throw new VariantlessBarcodeError();
        }
        if (
          (await this.deps.combos.countWithoutVariantForProduct(
            actor.businessId,
            product.product.id,
          )) > 0
        ) {
          throw new VariantlessComboComponentError();
        }
      }

      const sku = assertVariantSku(input.sku);
      const name = assertVariantName(input.name);
      const attributes = normalizeVariantAttributes(input.attributes);
      const created = await this.deps.variants.create({
        businessId: actor.businessId,
        productId: product.product.id,
        sku,
        name,
        attributes,
        attributesKey: variantAttributesKey(attributes),
      });
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: 'variant_created',
        actorUserId: actor.id,
        targetKind: 'variant',
        targetId: created.id,
        oldValues: null,
        newValues: {
          sku: created.sku,
          name: created.name,
          attributes: variantAttributesText(created.attributes),
          isActive: created.isActive,
        },
        occurredAt: now,
      });
      return toVariantSummary(created);
    });
  }

  /** `GET /catalog/variants/:variantId` (S30). */
  async get(session: CatalogSession, variantId: string): Promise<VariantSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const actor = await requireCatalogViewer(this.deps.actors, session);
      const found = await this.deps.variants.findInBusiness(variantId, actor.businessId);
      if (found === undefined) {
        throw new UnknownVariantError();
      }
      return toVariantSummary(found);
    });
  }

  /** `PATCH /catalog/variants/:variantId` (S30): the editable fields, sent whole. */
  async update(
    session: CatalogSession,
    variantId: string,
    input: UpdateVariantRequest,
  ): Promise<VariantSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireCatalogManager(this.deps.actors, session);
      const current = await this.deps.variants.lockInBusiness(variantId, actor.businessId);
      if (current === undefined) {
        throw new UnknownVariantError();
      }
      const sku = assertVariantSku(input.sku);
      const name = assertVariantName(input.name);
      const attributes = normalizeVariantAttributes(input.attributes);

      const changes = changedFields(current, { sku, name, attributes });
      if (changes === undefined) {
        return toVariantSummary(current);
      }
      const updated = await this.deps.variants.update({
        id: current.id,
        businessId: actor.businessId,
        sku,
        name,
        attributes,
        attributesKey: variantAttributesKey(attributes),
      });
      if (updated === undefined) {
        throw new UnknownVariantError();
      }
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: 'variant_updated',
        actorUserId: actor.id,
        targetKind: 'variant',
        targetId: updated.id,
        oldValues: changes.oldValues,
        newValues: changes.newValues,
        occurredAt: now,
      });
      return toVariantSummary(updated);
    });
  }

  /** `POST /catalog/variants/:variantId/deactivate`: never deleted (S30). */
  async deactivate(session: CatalogSession, variantId: string): Promise<VariantSummary> {
    return await this.setActive(session, variantId, false);
  }

  /** `POST /catalog/variants/:variantId/reactivate` (S30). */
  async reactivate(session: CatalogSession, variantId: string): Promise<VariantSummary> {
    return await this.setActive(session, variantId, true);
  }

  private async setActive(
    session: CatalogSession,
    variantId: string,
    isActive: boolean,
  ): Promise<VariantSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireCatalogManager(this.deps.actors, session);
      const current = await this.deps.variants.lockInBusiness(variantId, actor.businessId);
      if (current === undefined) {
        throw new UnknownVariantError();
      }
      if (current.isActive === isActive) {
        return toVariantSummary(current);
      }
      const updated = await this.deps.variants.setActive({
        id: current.id,
        businessId: actor.businessId,
        isActive,
      });
      if (updated === undefined) {
        throw new UnknownVariantError();
      }
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: isActive ? 'variant_reactivated' : 'variant_deactivated',
        actorUserId: actor.id,
        targetKind: 'variant',
        targetId: updated.id,
        oldValues: { isActive: current.isActive },
        newValues: { isActive: updated.isActive },
        occurredAt: now,
      });
      return toVariantSummary(updated);
    });
  }
}

interface ChangedFields {
  readonly oldValues: Readonly<Record<string, string | boolean | null>>;
  readonly newValues: Readonly<Record<string, string | boolean | null>>;
}

/**
 * The fields an edit changes, or `undefined` when it changes nothing (S12).
 *
 * The attribute map is compared as its JSON text: the same map sent in another
 * order is a new stored text and therefore an edit, while the combination it
 * identifies is unchanged (the unique index compares the canonical key).
 */
function changedFields(
  current: Variant,
  next: {
    readonly sku: string;
    readonly name: string;
    readonly attributes: VariantAttributes;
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
  const oldAttributes = variantAttributesText(current.attributes);
  const newAttributes = variantAttributesText(next.attributes);
  if (oldAttributes !== newAttributes) {
    oldValues['attributes'] = oldAttributes;
    newValues['attributes'] = newAttributes;
  }

  if (Object.keys(oldValues).length === 0) {
    return undefined;
  }
  return { oldValues, newValues };
}
