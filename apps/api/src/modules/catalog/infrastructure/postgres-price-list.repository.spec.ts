import { describe, expect, it } from 'vitest';
import { PRICE_ERROR_MESSAGES } from '@mipyme-os/contracts';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import type { PriceList } from '../domain/price-list';
import { DuplicatePriceListNameError, PriceListDefaultConflictError } from '../domain/price-errors';
import { PostgresPriceListRepository } from './postgres-price-list.repository';

/**
 * The two translations of the price-list adapter (S35).
 *
 * The adapter decides two things migration 0008 leaves to the server: a `23505`
 * on the name index is the `409` of a taken name, and a `23505` on the single
 * default index is the `409` of a flag that did not move. Both are ordinary
 * object code, so they are pinned here without a database; the rows the adapter
 * writes are proven by `prices.e2e.int.spec.ts`.
 *
 * The third rule pinned here is the shape of `makeDefault`: it clears the stored
 * default of the business **before** it sets the flag on the target. One
 * statement that rewrites both rows lets PostgreSQL check the non-deferrable
 * partial unique index row by row, and a target visited before the current
 * default leaves two defaults in the middle of the transaction, which the index
 * refuses (`23505`) — the failure this fix closes.
 */
const BUSINESS_ID = '11111111-1111-4111-8111-111111111111';
const TARGET_ID = '22222222-2222-4222-8222-222222222222';

/** The driver error drizzle wraps: the SQLSTATE and the constraint live in `cause`. */
function uniqueViolation(constraint: string): Error {
  const cause = Object.assign(new Error('duplicate key value violates unique constraint'), {
    code: '23505',
    constraint,
  });
  return new Error('Failed query', { cause });
}

/** A unit of work whose statements fail with `error`, like a real server would. */
function repositoryFailingWith(error: unknown): PostgresPriceListRepository {
  const unitOfWork = {
    currentTransaction: () => {
      throw error;
    },
  } as unknown as PostgresUnitOfWork;
  return new PostgresPriceListRepository(unitOfWork);
}

interface Recording {
  readonly repository: PostgresPriceListRepository;
  /** What each `set` of the unit wrote, in the order the adapter issued it. */
  readonly written: Record<string, unknown>[];
}

/** A unit of work that records the values of each statement and answers the target row. */
function recordingRepository(): Recording {
  const written: Record<string, unknown>[] = [];
  const target: PriceList = {
    id: TARGET_ID,
    businessId: BUSINESS_ID,
    name: 'Mayorista',
    isDefault: true,
    isActive: true,
  };
  const unitOfWork = {
    currentTransaction: () => ({
      update: () => ({
        set: (values: Record<string, unknown>) => {
          written.push({ ...values });
          return {
            where: () =>
              // The clear statement is awaited on its own; the second one asks for
              // the returning row.
              Object.assign(Promise.resolve([]), {
                returning: () => Promise.resolve([target]),
              }),
          };
        },
      }),
    }),
  } as unknown as PostgresUnitOfWork;
  return { repository: new PostgresPriceListRepository(unitOfWork), written };
}

describe('translating the unique violations of the price lists (S35)', () => {
  it('answers a lost default move as the conflict of the contract, not as a crash', async () => {
    const repository = repositoryFailingWith(
      uniqueViolation('catalog_price_list_single_default_unique'),
    );

    const failure = repository.makeDefault({ id: TARGET_ID, businessId: BUSINESS_ID });

    await expect(failure).rejects.toBeInstanceOf(PriceListDefaultConflictError);
    await expect(failure).rejects.toThrow(PRICE_ERROR_MESSAGES.defaultPriceListConflict);
  });

  it('keeps a taken name as the duplicate-name refusal of create and rename', async () => {
    const repository = repositoryFailingWith(
      uniqueViolation('catalog_price_list_business_name_lower_unique'),
    );

    await expect(
      repository.create({ businessId: BUSINESS_ID, name: 'Minorista', isDefault: false }),
    ).rejects.toBeInstanceOf(DuplicatePriceListNameError);
    await expect(
      repository.rename({ id: TARGET_ID, businessId: BUSINESS_ID, name: 'Minorista' }),
    ).rejects.toBeInstanceOf(DuplicatePriceListNameError);
  });

  it('lets a failure it does not know through untouched', async () => {
    const other = Object.assign(new Error('boom'), { code: '40001' });
    const repository = repositoryFailingWith(other);

    await expect(repository.makeDefault({ id: TARGET_ID, businessId: BUSINESS_ID })).rejects.toBe(
      other,
    );
    await expect(
      repository.create({ businessId: BUSINESS_ID, name: 'Minorista', isDefault: false }),
    ).rejects.toBe(other);
  });
});

describe('the statements of a default move (S35)', () => {
  it('clears the stored default before it sets the flag on the target', async () => {
    const { repository, written } = recordingRepository();

    const moved = await repository.makeDefault({ id: TARGET_ID, businessId: BUSINESS_ID });

    expect(written).toEqual([{ isDefault: false }, { isDefault: true }]);
    expect(moved).toMatchObject({ id: TARGET_ID, isDefault: true });
  });
});
