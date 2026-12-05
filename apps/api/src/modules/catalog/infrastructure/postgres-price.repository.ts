import { and, asc, eq, isNull, lte, or, sql, gt } from 'drizzle-orm';
import type { Price } from '../domain/price';
import type {
  NewPrice,
  PriceClose,
  PriceKey,
  PriceListQuery,
  PriceRepository,
  PriceValidityQuery,
} from '../application/ports/price.repository';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { postgresErrorCode } from '../../../platform/database/postgres-errors';
import { OverlappingPriceError } from '../domain/price-errors';
import { catalogPrice } from './catalog.schema';

/**
 * Drizzle adapter of `PriceRepository` (S36, S37).
 *
 * Every statement goes through `currentTransaction()`. A price is never updated in
 * place and never deleted here: `closeAt` writes `valid_to` and nothing else, and
 * no method removes a row.
 *
 * `catalog_price_no_overlap_exclusion` is the rule that makes two concurrent writes
 * safe: the server raises `23P01` for the second one and `create` turns it into
 * `OverlappingPriceError`, the `409` of the contract. It is the only exclusion
 * constraint of the table, so the code alone identifies it.
 *
 * The key of a price is compared with `variant_id is null` for a product-level
 * price, exactly like the `coalesce` of the exclusion constraint: `null` never
 * equals `null` in SQL, and a product-level price has to find its own open row.
 */
const columns = {
  id: catalogPrice.id,
  businessId: catalogPrice.businessId,
  priceListId: catalogPrice.priceListId,
  productId: catalogPrice.productId,
  variantId: catalogPrice.variantId,
  unitId: catalogPrice.unitId,
  currency: catalogPrice.currency,
  amount: catalogPrice.amount,
  validFrom: catalogPrice.validFrom,
  validTo: catalogPrice.validTo,
  createdAt: catalogPrice.createdAt,
  actorUserId: catalogPrice.actorUserId,
};

/** The key of a price, as the read and the write paths compare it. */
function keyOf(key: PriceKey) {
  return and(
    eq(catalogPrice.businessId, key.businessId),
    eq(catalogPrice.priceListId, key.priceListId),
    eq(catalogPrice.productId, key.productId),
    key.variantId === null
      ? isNull(catalogPrice.variantId)
      : eq(catalogPrice.variantId, key.variantId),
    eq(catalogPrice.unitId, key.unitId),
    eq(catalogPrice.currency, key.currency),
  );
}

/** The half-open range of S36: `at` is inside `[valid_from, valid_to)`. */
function openAt(at: Date) {
  return and(
    lte(catalogPrice.validFrom, at),
    or(isNull(catalogPrice.validTo), gt(catalogPrice.validTo, at)),
  );
}

export class PostgresPriceRepository implements PriceRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async list(query: PriceListQuery): Promise<readonly Price[]> {
    return await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(catalogPrice)
      .where(
        and(
          eq(catalogPrice.businessId, query.businessId),
          eq(catalogPrice.priceListId, query.priceListId),
          query.productId === undefined ? undefined : eq(catalogPrice.productId, query.productId),
          query.variantId === undefined ? undefined : eq(catalogPrice.variantId, query.variantId),
          query.at === undefined ? undefined : openAt(query.at),
        ),
      )
      // Ordered and bounded (S36, S37): the same key's history is newest first, and
      // the id breaks a tie so the page is stable.
      .orderBy(
        asc(catalogPrice.productId),
        sql`${catalogPrice.variantId} asc nulls first`,
        asc(catalogPrice.unitId),
        asc(catalogPrice.currency),
        sql`${catalogPrice.validFrom} desc`,
        asc(catalogPrice.id),
      )
      .limit(query.limit);
  }

  async findInBusiness(id: string, businessId: string): Promise<Price | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(catalogPrice)
      .where(and(eq(catalogPrice.id, id), eq(catalogPrice.businessId, businessId)))
      .limit(1);
    return rows[0];
  }

  async lockInBusiness(id: string, businessId: string): Promise<Price | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(catalogPrice)
      .where(and(eq(catalogPrice.id, id), eq(catalogPrice.businessId, businessId)))
      .for('update');
    return rows[0];
  }

  async lockOpenForKey(key: PriceKey): Promise<Price | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(catalogPrice)
      .where(and(keyOf(key), isNull(catalogPrice.validTo)))
      // S37: the row this write closes is taken for the rest of the unit, so two
      // parallel sets of one key serialise instead of both closing it.
      .for('update');
    return rows[0];
  }

  async listValidAt(query: PriceValidityQuery): Promise<readonly Price[]> {
    return await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(catalogPrice)
      .where(
        and(
          eq(catalogPrice.businessId, query.businessId),
          eq(catalogPrice.priceListId, query.priceListId),
          eq(catalogPrice.productId, query.productId),
          eq(catalogPrice.unitId, query.unitId),
          eq(catalogPrice.currency, query.currency),
          openAt(query.at),
        ),
      )
      // Both levels of the product come back — its variant prices and its
      // product-level one — because which of them applies is the domain's order
      // (S38), not the adapter's.
      .orderBy(asc(catalogPrice.id));
  }

  async create(input: NewPrice): Promise<Price> {
    try {
      const rows = await this.unitOfWork
        .currentTransaction()
        .insert(catalogPrice)
        .values({
          businessId: input.businessId,
          priceListId: input.priceListId,
          productId: input.productId,
          variantId: input.variantId,
          unitId: input.unitId,
          currency: input.currency,
          amount: input.amount,
          validFrom: input.validFrom,
          validTo: input.validTo,
          actorUserId: input.actorUserId,
        })
        .returning(columns);
      const row = rows[0];
      if (row === undefined) {
        throw new Error('La inserción del precio no devolvió ninguna fila.');
      }
      return row;
    } catch (error) {
      // S36: the exclusion constraint refused an overlapping range.
      if (postgresErrorCode(error) === '23P01') {
        throw new OverlappingPriceError();
      }
      throw error;
    }
  }

  async closeAt(input: PriceClose): Promise<Price | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .update(catalogPrice)
      // S37: only the end moves. The amount and the start of a stored price are
      // never rewritten.
      .set({ validTo: input.validTo })
      .where(
        and(
          eq(catalogPrice.id, input.id),
          eq(catalogPrice.businessId, input.businessId),
          isNull(catalogPrice.validTo),
        ),
      )
      .returning(columns);
    return rows[0];
  }
}
