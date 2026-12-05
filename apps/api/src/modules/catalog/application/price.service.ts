import type { CreatePriceRequest, EndPriceRequest, PriceSummary } from '@mipyme-os/contracts';
import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { Clock } from '../domain/ports/clock.port';
import type { CatalogActorRepository } from './ports/catalog-actor.repository';
import type { CatalogAuditRepository } from './ports/catalog-audit.repository';
import type { PriceListRepository } from './ports/price-list.repository';
import type { PriceRepository } from './ports/price.repository';
import type { ProductRepository } from './ports/product.repository';
import type { UnitRepository } from './ports/unit.repository';
import type { VariantRepository } from './ports/variant.repository';
import type { CatalogSession } from './catalog-actor';
import { requireCatalogPriceManager, requireCatalogViewer } from './catalog-actor';
import { toPriceSummary } from './catalog-views';
import {
  UnknownProductError,
  UnknownUnitError,
  UnknownVariantError,
} from '../domain/catalog-errors';
import {
  assertPriceAmount,
  assertPriceEndable,
  assertPriceTarget,
  assertPriceUnitConvertible,
  assertPriceValidity,
  closeOpenPriceAt,
  isRepeatOfOpenPrice,
  parsePriceInstant,
  samePriceAmount,
} from '../domain/price';
import { UnknownPriceError, UnknownPriceListError } from '../domain/price-errors';

/**
 * The prices of one list (S15, S36, S37).
 *
 * A price is the amount of one (list, product, variant, unit, currency) key for the
 * half-open range [`validFrom`, `validTo`). It is **never updated in place and
 * never deleted**: setting a new one reads the open price of the key `FOR UPDATE`,
 * closes it at the new start (only `valid_to` is written) and inserts the new row,
 * all in one unit of work. Ending a price writes the end of an open row and nothing
 * else.
 *
 * The refusals are the contract's: a start in the past (400), a unit without a
 * conversion to the product's base unit (400), a variant the product cannot have or
 * that belongs to another product (400), an amount that is not an exact decimal of
 * the kernel scale (400), an overlap the exclusion constraint refuses (409), and a
 * price that already started keeping its amount forever (409 when it is ended
 * twice).
 *
 * Repeating the current open amount — the padded `10.00000000` and a request of
 * `10` are the same amount — is a **no-op**: no row, no audit row (S37). The no-op
 * covers the repeat of that price only, meaning the same key and amount with no
 * end and a start that says "from now" while the row is already in force (or
 * repeats the stored start); a bounded end, a start that moves the price or a
 * request that starts before a scheduled row is a new price and takes the path
 * below, where closing that row earlier is refused instead of ignored.
 *
 * Lock order of a price write (S6, S35, S36), documented here because it is what
 * makes two parallel writes serialise instead of deadlocking: the **actor row**
 * (`requireCatalogPriceManager` holds it for the rest of the unit), the **price
 * list row**, the **product row `share`**, the **variant row `share`**, the **unit
 * rows `share` in `id` ascending order**, and then the **price rows** (`set` locks
 * the open price of its key, `end` locks the price it closes). The `end` path takes
 * only the actor and the price row it writes: it references no list, product,
 * variant or unit, so it can never wait behind a `set` that holds those.
 */
export const PRICE_SERVICE = Symbol('PriceService');

export interface PriceServiceDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly actors: CatalogActorRepository;
  readonly priceLists: PriceListRepository;
  readonly prices: PriceRepository;
  readonly products: ProductRepository;
  readonly variants: VariantRepository;
  readonly units: UnitRepository;
  readonly audit: CatalogAuditRepository;
  readonly clock: Clock;
}

/** Filters of the list of prices of one list (S36, S37). */
export interface PriceListFilterInput {
  readonly priceListId: string;
  readonly productId?: string;
  readonly variantId?: string;
  /** Only the prices valid at this instant. */
  readonly at?: Date;
  readonly limit: number;
}

export class PriceService {
  constructor(private readonly deps: PriceServiceDependencies) {}

  /** `GET /catalog/prices?priceListId=…` (S36, S37). */
  async list(
    session: CatalogSession,
    filter: PriceListFilterInput,
  ): Promise<readonly PriceSummary[]> {
    return await this.deps.unitOfWork.run(async () => {
      const actor = await requireCatalogViewer(this.deps.actors, session);
      const list = await this.deps.priceLists.findInBusiness(filter.priceListId, actor.businessId);
      if (list === undefined) {
        throw new UnknownPriceListError();
      }
      const rows = await this.deps.prices.list({
        businessId: actor.businessId,
        priceListId: list.id,
        ...(filter.productId === undefined ? {} : { productId: filter.productId }),
        ...(filter.variantId === undefined ? {} : { variantId: filter.variantId }),
        ...(filter.at === undefined ? {} : { at: filter.at }),
        limit: filter.limit,
      });
      return rows.map(toPriceSummary);
    });
  }

  /** `GET /catalog/prices/:priceId` (S36). */
  async get(session: CatalogSession, priceId: string): Promise<PriceSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const actor = await requireCatalogViewer(this.deps.actors, session);
      const price = await this.deps.prices.findInBusiness(priceId, actor.businessId);
      if (price === undefined) {
        throw new UnknownPriceError();
      }
      return toPriceSummary(price);
    });
  }

  /** `POST /catalog/prices` (S36, S37). */
  async set(session: CatalogSession, input: CreatePriceRequest): Promise<PriceSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireCatalogPriceManager(this.deps.actors, session);

      // The body's own rules first: an amount the column cannot hold or a range
      // that is already behind the clock is not worth a lock (S36, S37).
      const money = assertPriceAmount({ amount: input.amount, currency: input.currency });
      const validFrom = parsePriceInstant(input.validFrom, 'validFrom');
      const validTo = input.validTo === null ? null : parsePriceInstant(input.validTo, 'validTo');
      assertPriceValidity({ validFrom, validTo }, now);

      // The list of the price (S35): the row lock keeps its flags from moving while
      // the price is written.
      const list = await this.deps.priceLists.lockInBusiness(input.priceListId, actor.businessId);
      if (list === undefined) {
        throw new UnknownPriceListError();
      }

      // The product `share`: only referenced, but its base unit, its variants and
      // its kind cannot change behind the price (S36).
      const [product] = await this.deps.products.lockRows(
        actor.businessId,
        [input.productId],
        'share',
      );
      if (product === undefined) {
        throw new UnknownProductError();
      }

      // The variant `share`, read inside the business: a variant of **another**
      // product is found here on purpose, so the domain answers the `400` of S36
      // next to `variantId` instead of the `404` of an id that is not a row.
      const variantRows =
        input.variantId === null
          ? []
          : await this.deps.variants.lockRows({
              businessId: actor.businessId,
              ids: [input.variantId],
              strength: 'share',
            });
      const variantRow = variantRows[0] ?? null;
      if (input.variantId !== null && variantRow === null) {
        throw new UnknownVariantError();
      }
      const productHasVariants =
        (await this.deps.variants.countForProduct(actor.businessId, product.id)) > 0;
      assertPriceTarget({
        productId: product.id,
        variantId: input.variantId,
        product: { id: product.id, hasVariants: productHasVariants },
        variant:
          variantRow === null ? null : { id: variantRow.id, productId: variantRow.productId },
      });

      // The unit and the base unit `share` in one statement, in `id` order, so a
      // factor update of the pair waits and cannot change after the price (S9).
      const unitRows = await this.deps.units.lockRows(
        actor.businessId,
        [...new Set([input.unitId, product.baseUnitId])],
        'share',
      );
      if (!unitRows.some((unit) => unit.id === input.unitId)) {
        throw new UnknownUnitError();
      }
      const conversions = await this.deps.units.listConversions(actor.businessId, input.unitId);
      assertPriceUnitConvertible({
        unitId: input.unitId,
        baseUnitId: product.baseUnitId,
        conversions,
      });

      // S37: the open price of this key, locked for the rest of the unit. Two
      // parallel sets of one key wait here, and the second one sees the row the
      // first one closed.
      const open = await this.deps.prices.lockOpenForKey({
        businessId: actor.businessId,
        priceListId: list.id,
        productId: product.id,
        variantId: input.variantId,
        unitId: input.unitId,
        currency: money.currency,
      });
      if (
        open !== undefined &&
        samePriceAmount(
          { amount: open.amount, currency: open.currency },
          { amount: money.amount, currency: money.currency },
        ) &&
        isRepeatOfOpenPrice({ validFrom, validTo }, open, now)
      ) {
        // S37: repeating the current open price is a no-op — no row and no trail
        // row. A bounded end or a start that moves the price is not a repeat: it
        // takes the normal path below, so its range is stored instead of ignored.
        return toPriceSummary(open);
      }
      if (open !== undefined) {
        // The open price keeps its amount and its start forever; only its end moves.
        const closed = closeOpenPriceAt(
          { validFrom: open.validFrom, validTo: open.validTo },
          validFrom,
        );
        await this.deps.prices.closeAt({
          id: open.id,
          businessId: actor.businessId,
          validTo: closed.validTo ?? validFrom,
        });
      }

      const created = await this.deps.prices.create({
        businessId: actor.businessId,
        priceListId: list.id,
        productId: product.id,
        variantId: input.variantId,
        unitId: input.unitId,
        currency: money.currency,
        amount: money.amount,
        validFrom,
        validTo,
        actorUserId: actor.id,
      });
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: 'price_set',
        actorUserId: actor.id,
        targetKind: 'price',
        targetId: created.id,
        // S16, S39: the old amount and currency when this closes another price.
        oldValues: open === undefined ? null : { amount: open.amount, currency: open.currency },
        newValues: {
          amount: created.amount,
          currency: created.currency,
          validFrom: created.validFrom.toISOString(),
        },
        occurredAt: now,
      });
      return toPriceSummary(created);
    });
  }

  /** `POST /catalog/prices/:priceId/end` (S37). */
  async end(
    session: CatalogSession,
    priceId: string,
    input: EndPriceRequest,
  ): Promise<PriceSummary> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireCatalogPriceManager(this.deps.actors, session);
      const current = await this.deps.prices.lockInBusiness(priceId, actor.businessId);
      if (current === undefined) {
        throw new UnknownPriceError();
      }
      const at = parsePriceInstant(input.validTo, 'validTo');
      assertPriceEndable({ validFrom: current.validFrom, validTo: current.validTo }, at, now);
      const closed = await this.deps.prices.closeAt({
        id: current.id,
        businessId: actor.businessId,
        validTo: at,
      });
      if (closed === undefined) {
        throw new UnknownPriceError();
      }
      await this.deps.audit.append({
        businessId: actor.businessId,
        event: 'price_ended',
        actorUserId: actor.id,
        targetKind: 'price',
        targetId: closed.id,
        oldValues: {
          amount: current.amount,
          currency: current.currency,
          validTo: null,
        },
        newValues: {
          amount: closed.amount,
          currency: closed.currency,
          validTo: at.toISOString(),
        },
        occurredAt: now,
      });
      return toPriceSummary(closed);
    });
  }
}
