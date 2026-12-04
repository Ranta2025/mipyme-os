import type { ComboSummary } from '@mipyme-os/contracts';
import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { CatalogActorRepository } from './ports/catalog-actor.repository';
import type { CatalogAuditRepository } from './ports/catalog-audit.repository';
import type { ComboComponentView, ComboRepository } from './ports/combo.repository';
import type { ProductRepository } from './ports/product.repository';
import type { VariantRepository } from './ports/variant.repository';
import type { CatalogSession } from './catalog-actor';
import { requireCatalogManager, requireCatalogViewer } from './catalog-actor';
import { toComboSummary } from './catalog-views';
import { NotAComboProductError, UnknownProductError } from '../domain/catalog-errors';
import {
  assertComboComponents,
  comboComponentsText,
  type ComboComponentFacts,
  type ResolvedComboComponent,
} from '../domain/combo';
import type { Product } from '../domain/catalog-types';
import type { Clock } from '../domain/ports/clock.port';
import { parseCatalogDecimal, sameDecimal } from '../domain/quantity';

/**
 * The components of a combo (S32, S33).
 *
 * A combo has no stock of its own: it is a list of 1 to 50 components, and the
 * list is **replaced as a whole** by one request. The rules live in
 * `assertComboComponents`, a pure function over the facts this use case resolves
 * inside its transaction — the kind of each component product, whether it has
 * variants, whether it is sold by weight, and which variant the component names —
 * so no rule is written twice and the interface only has to pick the envelope.
 *
 * The replacement writes the list and one audit row (`combo_components_replaced`,
 * with the old and the new list) in the same unit of work, so a rollback takes
 * both with it. Repeating the stored list writes nothing at all: no row, no audit.
 * Only a `combo` product has components; the kind cannot change afterwards (S14),
 * so a product of another kind answers the `409` of the contract.
 *
 * A read never takes a write lock and a component that was deactivated later keeps
 * its place in the list, reported with `isActive: false`: deactivating a product or
 * a variant never changes a combo (S33).
 *
 * **Lock order of every catalog write** (S6, decisions 0007/0013): the actor row
 * first — `requireCatalogManager` holds it for the rest of the unit —, then the
 * product rows in `id` ascending order, then the unit and variant rows, also in
 * `id` ascending order within each class. A replacement takes its own combo
 * `update` (it is the row whose list changes and two replacements must serialise
 * on it) and then its component products `share` (it only references them, but no
 * product may change its kind, its variants or its weight rule behind the list).
 * The variants the components name are taken `share` last, so two replacements
 * that name the same variants in another order wait in the same order and no
 * cycle forms.
 */
export const COMBO_SERVICE = Symbol('ComboService');

export interface ComboServiceDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly actors: CatalogActorRepository;
  readonly products: ProductRepository;
  readonly variants: VariantRepository;
  readonly combos: ComboRepository;
  readonly audit: CatalogAuditRepository;
  readonly clock: Clock;
}

/**
 * One component of the request, with the quantity the body carried.
 *
 * The quantity stays `unknown` on purpose: whether it may have decimals depends on
 * the component product, so the rule belongs to the domain function that knows
 * that product, not to the body parser (S32).
 */
export interface ComboComponentBody {
  readonly productId: string;
  readonly variantId: string | null;
  readonly quantity: unknown;
}

/** Body of the request that replaces the whole list of one combo (S32). */
export interface ReplaceComboComponentsBody {
  readonly components: readonly ComboComponentBody[];
}

export class ComboService {
  constructor(private readonly deps: ComboServiceDependencies) {}

  /** `GET /catalog/products/:productId/combo` (S32, S33). */
  async get(session: CatalogSession, productId: string): Promise<ComboSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const actor = await requireCatalogViewer(this.deps.actors, session);
      const product = await this.deps.products.findInBusiness(productId, actor.businessId);
      if (product === undefined) {
        throw new UnknownProductError();
      }
      assertComboProduct(product.product);
      const components = await this.deps.combos.listForCombo(actor.businessId, product.product.id);
      return toComboSummary(product.product.id, components);
    });
  }

  /** `PUT /catalog/products/:productId/combo` (S32, S33): the whole list at once. */
  async replace(
    session: CatalogSession,
    productId: string,
    input: ReplaceComboComponentsBody,
  ): Promise<ComboSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireCatalogManager(this.deps.actors, session);

      // The actor row is locked; the combo product follows `update`, because it is
      // the row whose list changes and two replacements must serialise on it.
      const [combo] = await this.deps.products.lockRows(actor.businessId, [productId], 'update');
      if (combo === undefined) {
        throw new UnknownProductError();
      }
      assertComboProduct(combo);

      const componentProductIds = [
        ...new Set(input.components.map((component) => component.productId)),
      ].sort();
      const componentProducts =
        componentProductIds.length === 0
          ? []
          : await this.deps.products.lockRows(actor.businessId, componentProductIds, 'share');
      const productsById = new Map(componentProducts.map((product) => [product.id, product]));
      for (const componentProductId of componentProductIds) {
        // A component of another business is not a row of this one (S7, S33).
        if (!productsById.has(componentProductId)) {
          throw new UnknownProductError();
        }
      }

      const variantCounts = await this.deps.variants.countByProduct(
        actor.businessId,
        componentProductIds,
      );
      const namedVariantIds = [
        ...new Set(
          input.components.flatMap((component) =>
            component.variantId === null ? [] : [component.variantId],
          ),
        ),
      ].sort();
      const namedVariants =
        namedVariantIds.length === 0
          ? []
          : await this.deps.variants.lockRows({
              businessId: actor.businessId,
              ids: namedVariantIds,
              strength: 'share',
            });
      const variantsById = new Map(namedVariants.map((variant) => [variant.id, variant]));

      const facts = input.components.map((component) =>
        factsOf(component, productsById, variantsById, variantCounts),
      );
      const resolved = assertComboComponents({ comboProductId: combo.id, components: facts });

      // After the locks, so the comparison sees the list this unit is serialised on.
      const stored = await this.deps.combos.listForCombo(actor.businessId, combo.id);
      if (sameComponentList(stored, resolved)) {
        return toComboSummary(combo.id, stored);
      }

      await this.deps.combos.replace({
        businessId: actor.businessId,
        comboProductId: combo.id,
        components: resolved.map((component, position) => ({ ...component, position })),
      });
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: 'combo_components_replaced',
        actorUserId: actor.id,
        targetKind: 'combo',
        targetId: combo.id,
        // S32: the first replacement has no previous list to keep.
        oldValues: stored.length === 0 ? null : { components: storedComponentsText(stored) },
        newValues: { components: comboComponentsText(resolved) },
        occurredAt: now,
      });

      return toComboSummary(
        combo.id,
        await this.deps.combos.listForCombo(actor.businessId, combo.id),
      );
    });
  }
}

/** Only a `combo` product has a component list (S32). */
function assertComboProduct(product: Product): void {
  if (product.type !== 'combo') {
    throw new NotAComboProductError();
  }
}

/** The facts the domain needs about one component of the request (S32). */
function factsOf(
  component: ComboComponentBody,
  productsById: ReadonlyMap<string, Product>,
  variantsById: ReadonlyMap<string, { readonly id: string; readonly productId: string }>,
  variantCounts: ReadonlyMap<string, number>,
): ComboComponentFacts {
  const product = productsById.get(component.productId);
  if (product === undefined) {
    throw new UnknownProductError();
  }
  // A variant of another product is not a variant of this one: it resolves here to
  // "not found", which is the `404` the contract has for it (S31, S32).
  const named = component.variantId === null ? undefined : variantsById.get(component.variantId);
  const variant = named !== undefined && named.productId === product.id ? named : undefined;

  return {
    productId: component.productId,
    variantId: component.variantId,
    quantity: component.quantity,
    product: {
      id: product.id,
      type: product.type,
      soldByWeight: product.soldByWeight,
      hasVariants: (variantCounts.get(product.id) ?? 0) > 0,
    },
    variant,
  };
}

/**
 * Whether the request states exactly the stored list (S32).
 *
 * The order is part of the list, so the same components in another order are a new
 * list; the quantities are compared as exact decimals, so `2` and the padded
 * `2.0000` of the column are the same stored value and not a change.
 */
function sameComponentList(
  stored: readonly ComboComponentView[],
  resolved: readonly ResolvedComboComponent[],
): boolean {
  if (stored.length !== resolved.length) {
    return false;
  }
  return stored.every((view, index) => {
    const next = resolved[index];
    return (
      next !== undefined &&
      view.component.componentProductId === next.productId &&
      view.component.componentVariantId === next.variantId &&
      sameDecimal(view.component.quantity, next.quantity)
    );
  });
}

/** The stored list as the audit trail keeps it: the padded column, read exactly. */
function storedComponentsText(stored: readonly ComboComponentView[]): string {
  return comboComponentsText(
    stored.map((view) => ({
      productId: view.component.componentProductId,
      variantId: view.component.componentVariantId,
      quantity: parseCatalogDecimal(view.component.quantity, 'quantity'),
    })),
  );
}
