import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import {
  type IntegrationDatabase,
  startIntegrationDatabase,
} from '../../../platform/testing/integration-database.test-support';
import { SetupAlreadyCompletedError } from '../domain/identity-errors';
import { PostgresBusinessRepository } from './postgres-business.repository';

/**
 * The concurrent setup race (S2), decided by the database.
 *
 * The HTTP-level test starts two real setups at once, but two requests can also
 * pass one after the other — then the "does a business exist?" read is what
 * refuses the second one, and the constraint is never exercised. This test takes
 * the timing out of the picture: one unit inserts the business and stays open
 * while a second unit tries to insert another. Whatever the order, PostgreSQL
 * accepts exactly one, the adapter translates `23505` into the domain error and
 * the install keeps a single business.
 *
 * With the unique constraint downgraded to a plain index this test fails: both
 * inserts commit. That is what makes it the proof of the rule instead of a
 * description of it.
 */
let target: IntegrationDatabase | undefined;

beforeEach(async () => {
  target = await startIntegrationDatabase();
  await target.migrate();
});

afterEach(async () => {
  await target?.close();
  target = undefined;
});

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe('PostgresBusinessRepository (S2)', () => {
  it('refuses the second business of two overlapping setups and keeps exactly one', async () => {
    const database = target;
    if (database === undefined) {
      throw new Error('sin base de datos de integración');
    }
    const unitOfWork: PostgresUnitOfWork = database.unitOfWork;
    const repository = new PostgresBusinessRepository(unitOfWork);
    const firstInserted = deferred();
    const releaseFirst = deferred();

    const first = unitOfWork.run(async () => {
      await repository.create({ name: 'Bodega La Esquina' });
      firstInserted.resolve();
      await releaseFirst.promise;
    });
    await firstInserted.promise;

    const second = unitOfWork.run(async () => await repository.create({ name: 'Otra Bodega' }));
    // Give the second unit time to reach the insert: a duplicate key waits for the
    // first transaction, so it only fails once the first one commits.
    await new Promise((resolve) => setTimeout(resolve, 100));
    releaseFirst.resolve();

    await expect(first).resolves.toBeUndefined();
    await expect(second).rejects.toBeInstanceOf(SetupAlreadyCompletedError);

    const rows = await database.query<{ total: number; name: string }>(
      'select count(*)::int as total, min(name) as name from business',
    );
    expect(rows.rows[0]?.total).toBe(1);
    expect(rows.rows[0]?.name).toBe('Bodega La Esquina');
  });

  it('counts the businesses of the install', async () => {
    const database = target;
    if (database === undefined) {
      throw new Error('sin base de datos de integración');
    }
    const repository = new PostgresBusinessRepository(database.unitOfWork);

    await expect(database.unitOfWork.run(async () => await repository.count())).resolves.toBe(0);
    await database.unitOfWork.run(async () => {
      await repository.create({ name: 'Bodega La Esquina' });
    });
    await expect(database.unitOfWork.run(async () => await repository.count())).resolves.toBe(1);
  });
});
