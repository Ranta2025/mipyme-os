import { and, asc, eq, ne, sql } from 'drizzle-orm';
import type { PriceList } from '../domain/price-list';
import type {
  NewPriceList,
  PriceListActiveChange,
  PriceListDefaultChange,
  PriceListEdit,
  PriceListRepository,
} from '../application/ports/price-list.repository';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { postgresErrorCode } from '../../../platform/database/postgres-errors';
import { DuplicatePriceListNameError, PriceListDefaultConflictError } from '../domain/price-errors';
import { catalogPriceList } from './catalog.schema';

/**
 * Drizzle adapter of `PriceListRepository` (S35).
 *
 * Every statement goes through `currentTransaction()`. Two things migration 0008
 * decides are translated here and nowhere else:
 *
 * - `catalog_price_list_business_name_lower_unique` raises `23505` and becomes
 *   `DuplicatePriceListNameError`, so two parallel creations of one name leave
 *   exactly one winner and the loser answers the `409` of the contract;
 * - `makeDefault` clears the stored default of the business and then sets the flag
 *   on the target, as **two statements** of one transaction. The partial unique
 *   index of the single default is not deferrable and PostgreSQL checks it row by
 *   row, so one statement that rewrites both rows can leave two defaults in the
 *   middle when it visits the target before the current default — which is what
 *   `Minorista` (default), `Mayorista`, `Mayorista` default, `Minorista` default
 *   did. Clearing first empties the index and the second statement adds one row.
 * - `catalog_price_list_single_default_unique` still answers `23505` when a writer
 *   that skipped the row locks gets there first; `makeDefault` turns it into
 *   `PriceListDefaultConflictError`, the retryable `409` of the contract.
 *
 * `lockCreateScope` is the only lock of the block that is not a row lock: on an
 * empty business there is no list row to take, and the first list decides the
 * default flag. A transaction-scoped advisory lock keyed on the business makes two
 * parallel first creations wait for each other; the identity module already uses
 * the same primitive (`postgres-login-throttle.repository.ts`).
 */
const columns = {
  id: catalogPriceList.id,
  businessId: catalogPriceList.businessId,
  name: catalogPriceList.name,
  isDefault: catalogPriceList.isDefault,
  isActive: catalogPriceList.isActive,
};

const NAME_CONSTRAINT = 'catalog_price_list_business_name_lower_unique';
const DEFAULT_CONSTRAINT = 'catalog_price_list_single_default_unique';

/** The constraint a `23505` broke, when the server reports it. */
function uniqueConstraintOf(error: unknown): string | undefined {
  for (const candidate of [error, (error as { cause?: unknown } | null)?.cause]) {
    if (typeof candidate !== 'object' || candidate === null) {
      continue;
    }
    const constraint = (candidate as { constraint?: unknown }).constraint;
    if (typeof constraint === 'string') {
      return constraint;
    }
  }
  return undefined;
}

function translateUniqueViolation(error: unknown): never {
  if (postgresErrorCode(error) === '23505' && uniqueConstraintOf(error) === NAME_CONSTRAINT) {
    throw new DuplicatePriceListNameError();
  }
  throw error;
}

/**
 * A `23505` on the single default flag is a conflict the client retries, not a bug
 * (S35). Untranslated it would leave the request as a `500` with the whole unit
 * rolled back, which the panel cannot tell apart from a real failure.
 */
function translateDefaultViolation(error: unknown): never {
  if (postgresErrorCode(error) === '23505' && uniqueConstraintOf(error) === DEFAULT_CONSTRAINT) {
    throw new PriceListDefaultConflictError();
  }
  throw error;
}

export class PostgresPriceListRepository implements PriceListRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async list(businessId: string): Promise<readonly PriceList[]> {
    return await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(catalogPriceList)
      .where(eq(catalogPriceList.businessId, businessId))
      .orderBy(sql`lower(${catalogPriceList.name})`, asc(catalogPriceList.id));
  }

  async findInBusiness(id: string, businessId: string): Promise<PriceList | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(catalogPriceList)
      .where(and(eq(catalogPriceList.id, id), eq(catalogPriceList.businessId, businessId)))
      .limit(1);
    return rows[0];
  }

  async findDefault(businessId: string): Promise<PriceList | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(catalogPriceList)
      .where(and(eq(catalogPriceList.businessId, businessId), eq(catalogPriceList.isDefault, true)))
      .limit(1);
    return rows[0];
  }

  async lockCreateScope(businessId: string): Promise<void> {
    await this.unitOfWork
      .currentTransaction()
      .execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`catalog_price_list:${businessId}`}, 0))`,
      );
  }

  async lockAllInBusiness(businessId: string): Promise<readonly PriceList[]> {
    return await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(catalogPriceList)
      .where(eq(catalogPriceList.businessId, businessId))
      // The fixed order of S6: `id` ascending, so two `make-default` requests wait
      // for each other in one order and the second one reads what the first wrote.
      .orderBy(asc(catalogPriceList.id))
      .for('update');
  }

  async lockInBusiness(id: string, businessId: string): Promise<PriceList | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(catalogPriceList)
      .where(and(eq(catalogPriceList.id, id), eq(catalogPriceList.businessId, businessId)))
      .for('update');
    return rows[0];
  }

  async create(input: NewPriceList): Promise<PriceList> {
    try {
      const rows = await this.unitOfWork
        .currentTransaction()
        .insert(catalogPriceList)
        .values({
          businessId: input.businessId,
          name: input.name,
          isDefault: input.isDefault,
        })
        .returning(columns);
      const row = rows[0];
      if (row === undefined) {
        throw new Error('La inserción de la lista de precios no devolvió ninguna fila.');
      }
      return row;
    } catch (error) {
      translateUniqueViolation(error);
    }
  }

  async rename(input: PriceListEdit): Promise<PriceList | undefined> {
    try {
      const rows = await this.unitOfWork
        .currentTransaction()
        .update(catalogPriceList)
        .set({ name: input.name })
        .where(
          and(eq(catalogPriceList.id, input.id), eq(catalogPriceList.businessId, input.businessId)),
        )
        .returning(columns);
      return rows[0];
    } catch (error) {
      translateUniqueViolation(error);
    }
  }

  async setActive(input: PriceListActiveChange): Promise<PriceList | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .update(catalogPriceList)
      .set({ isActive: input.isActive })
      .where(
        and(eq(catalogPriceList.id, input.id), eq(catalogPriceList.businessId, input.businessId)),
      )
      .returning(columns);
    return rows[0];
  }

  async makeDefault(input: PriceListDefaultChange): Promise<PriceList | undefined> {
    try {
      const transaction = this.unitOfWork.currentTransaction();
      // Two statements, in this order (S35): the partial unique index of the single
      // default is checked row by row, so rewriting both rows in one statement can
      // momentarily hold two defaults and the index refuses it. Clearing the stored
      // default of the business first — any row but the target, whose flag the
      // second statement writes anyway — empties the index, and the second one adds
      // the row the request named.
      await transaction
        .update(catalogPriceList)
        .set({ isDefault: false })
        .where(
          and(
            eq(catalogPriceList.businessId, input.businessId),
            eq(catalogPriceList.isDefault, true),
            ne(catalogPriceList.id, input.id),
          ),
        );
      const rows = await transaction
        .update(catalogPriceList)
        .set({ isDefault: true })
        .where(
          and(eq(catalogPriceList.id, input.id), eq(catalogPriceList.businessId, input.businessId)),
        )
        .returning(columns);
      return rows[0];
    } catch (error) {
      translateDefaultViolation(error);
    }
  }
}
