import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UnitOfWorkClosedError, UnitOfWorkRollbackOnlyError } from '../../kernel/unit-of-work';
import { MissingTransactionError } from './postgres-unit-of-work';
import {
  type IntegrationDatabase,
  postgresErrorCode,
  runInTransaction,
  startIntegrationDatabase,
  transactionIdentity,
} from '../testing/integration-database.test-support';

/**
 * The kernel `UnitOfWork` contract against a real PostgreSQL 18.
 *
 * These are the proofs a fake cannot give: the commit is a WAL flush, the
 * rollback is the server discarding the transaction, and `SELECT ... FOR UPDATE`
 * is what serializes two concurrent units. Everything runs in a throwaway schema
 * created and dropped by the harness.
 */

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

interface BalanceRow {
  balance: string;
}

describe('PostgresUnitOfWork', () => {
  let target: IntegrationDatabase;

  beforeAll(async () => {
    target = await startIntegrationDatabase();
  });

  afterAll(async () => {
    await target.close();
  });

  it('commits the writes of a finished unit and keeps the numeric precision', async () => {
    await target.unitOfWork.run(async () => {
      await runInTransaction(
        target.unitOfWork,
        `insert into ${target.table} (id, balance, note) values (2, 10.5, 'venta')`,
      );
    });

    const rows = await target.query<BalanceRow>(
      `select balance::text as balance from ${target.table} where id = 2`,
    );

    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0]?.balance).toBe('10.50000000');
  });

  it('discards every write of a failed unit and rethrows the error', async () => {
    const failure = new Error('la venta falló');

    await expect(
      target.unitOfWork.run(async () => {
        await runInTransaction(
          target.unitOfWork,
          `insert into ${target.table} (id, balance) values (3, 99)`,
        );
        throw failure;
      }),
    ).rejects.toBe(failure);

    const rows = await target.query(`select 1 from ${target.table} where id = 3`);

    expect(rows.rowCount).toBe(0);
  });

  it('joins the ambient transaction when run() is nested', async () => {
    const identities = await target.unitOfWork.run(async () => {
      const outer = await transactionIdentity(target.unitOfWork);
      await runInTransaction(
        target.unitOfWork,
        `insert into ${target.table} (id, balance) values (4, 20)`,
      );
      const nested = await target.unitOfWork.run(async () => {
        await runInTransaction(
          target.unitOfWork,
          `update ${target.table} set note = 'anidado' where id = 4`,
        );
        return await transactionIdentity(target.unitOfWork);
      });
      return { outer, nested };
    });

    // Same transaction and same connection: the nested call opened nothing.
    expect(identities.nested).toEqual(identities.outer);

    const rows = await target.query<{ note: string }>(
      `select note from ${target.table} where id = 4`,
    );
    expect(rows.rows[0]?.note).toBe('anidado');
  });

  it('rolls back the whole unit when the nested work fails', async () => {
    await expect(
      target.unitOfWork.run(async () => {
        await runInTransaction(
          target.unitOfWork,
          `insert into ${target.table} (id, balance) values (5, 30)`,
        );
        await target.unitOfWork.run(async () => {
          await runInTransaction(
            target.unitOfWork,
            `insert into ${target.table} (id, balance) values (6, 40)`,
          );
          throw new Error('falló el paso anidado');
        });
      }),
    ).rejects.toThrow('falló el paso anidado');

    const rows = await target.query(`select 1 from ${target.table} where id in (5, 6)`);

    expect(rows.rowCount).toBe(0);
  });

  it('discards every write when the outer work swallows a nested failure and resolves', async () => {
    const nestedFailure = new Error('falló el paso anidado');
    let outerResolved = false;

    const error = await target.unitOfWork
      .run(async () => {
        await runInTransaction(
          target.unitOfWork,
          `insert into ${target.table} (id, balance) values (7, 50)`,
        );
        await target.unitOfWork
          .run(async () => {
            await runInTransaction(
              target.unitOfWork,
              `insert into ${target.table} (id, balance) values (8, 60)`,
            );
            throw nestedFailure;
          })
          .catch(() => undefined);
        await runInTransaction(
          target.unitOfWork,
          `insert into ${target.table} (id, balance) values (9, 70)`,
        );
        outerResolved = true;
      })
      .catch((caught: unknown) => caught);

    expect(outerResolved).toBe(true);
    expect(error).toBeInstanceOf(UnitOfWorkRollbackOnlyError);
    expect((error as Error).cause).toBe(nestedFailure);

    const rows = await target.query(`select 1 from ${target.table} where id in (7, 8, 9)`);
    expect(rows.rowCount).toBe(0);

    // The ambient unit is gone: the next run starts clean and commits.
    await target.unitOfWork.run(async () => {
      await runInTransaction(
        target.unitOfWork,
        `insert into ${target.table} (id, balance) values (12, 80)`,
      );
    });

    const committed = await target.query(`select 1 from ${target.table} where id = 12`);
    expect(committed.rowCount).toBe(1);
  });

  it('discards every write when an intermediate level swallows a nested failure', async () => {
    const nestedFailure = new Error('falló el paso profundo');

    const intermediate = async (): Promise<void> => {
      await target.unitOfWork.run(async () => {
        await runInTransaction(
          target.unitOfWork,
          `insert into ${target.table} (id, balance) values (11, 90)`,
        );
        throw nestedFailure;
      });
    };

    await expect(
      target.unitOfWork.run(async () => {
        await runInTransaction(
          target.unitOfWork,
          `insert into ${target.table} (id, balance) values (10, 80)`,
        );
        await intermediate().catch(() => undefined);
      }),
    ).rejects.toBeInstanceOf(UnitOfWorkRollbackOnlyError);

    const rows = await target.query(`select 1 from ${target.table} where id in (10, 11)`);
    expect(rows.rowCount).toBe(0);
  });

  it('leaves no ambient transaction behind after a failure', async () => {
    await expect(
      target.unitOfWork.run(() => Promise.reject(new Error('falló'))),
    ).rejects.toThrow('falló');

    expect(() => target.unitOfWork.currentTransaction()).toThrow(MissingTransactionError);
  });

  it('rejects a late nested run that writes and then fails, and leaves no row (scenario C)', async () => {
    const gate = deferred();
    const lateFailure = new Error('la escritura tardía falló');
    let lateRun: Promise<unknown> = Promise.resolve();

    await target.unitOfWork.run(async () => {
      await runInTransaction(
        target.unitOfWork,
        `insert into ${target.table} (id, balance) values (20, 100)`,
      );
      // The nested call joins the open unit, but its insert is delayed until the
      // unit committed: the leftover async context still holds the finished
      // transaction, and the old bug landed that row on a released connection.
      lateRun = target.unitOfWork.run(async () => {
        await gate.promise;
        await runInTransaction(
          target.unitOfWork,
          `insert into ${target.table} (id, balance) values (21, 100)`,
        );
        throw lateFailure;
      });
    });

    const outcome = lateRun.catch((caught: unknown) => caught);
    gate.resolve();
    const error = await outcome;

    expect(error).toBeInstanceOf(UnitOfWorkClosedError);
    expect(error).not.toBe(lateFailure);

    const committed = await target.query(`select 1 from ${target.table} where id = 20`);
    expect(committed.rowCount).toBe(1);
    const late = await target.query(`select 1 from ${target.table} where id = 21`);
    expect(late.rowCount).toBe(0);
  });

  it('rejects a late nested run that only writes, and leaves no row (scenario D)', async () => {
    const gate = deferred();
    let lateRun: Promise<unknown> = Promise.resolve();

    await target.unitOfWork.run(() => {
      lateRun = target.unitOfWork.run(async () => {
        await gate.promise;
        await runInTransaction(
          target.unitOfWork,
          `insert into ${target.table} (id, balance) values (22, 100)`,
        );
      });
      return Promise.resolve();
    });

    const outcome = lateRun.catch((caught: unknown) => caught);
    gate.resolve();

    expect(await outcome).toBeInstanceOf(UnitOfWorkClosedError);

    const late = await target.query(`select 1 from ${target.table} where id = 22`);
    expect(late.rowCount).toBe(0);

    // A fresh context is a new unit: it still commits normally.
    await target.unitOfWork.run(async () => {
      await runInTransaction(
        target.unitOfWork,
        `insert into ${target.table} (id, balance) values (23, 100)`,
      );
    });

    const fresh = await target.query(`select 1 from ${target.table} where id = 23`);
    expect(fresh.rowCount).toBe(1);
  });

  it('rejects currentTransaction() from the leftover context of a closed unit', async () => {
    const gate = deferred();
    let lateProbe: Promise<unknown> = Promise.resolve();

    await target.unitOfWork.run(() => {
      lateProbe = (async () => {
        await gate.promise;
        return target.unitOfWork.currentTransaction();
      })();
      return Promise.resolve();
    });

    const outcome = lateProbe.catch((caught: unknown) => caught);
    gate.resolve();

    expect(await outcome).toBeInstanceOf(UnitOfWorkClosedError);
  });

  it('lets a plain SELECT read the old value while the row is locked', async () => {
    const lockAcquired = deferred();
    const release = deferred();

    const holder = target.unitOfWork.run(async () => {
      await runInTransaction(
        target.unitOfWork,
        `select balance from ${target.table} where id = 1 for update`,
      );
      await runInTransaction(
        target.unitOfWork,
        `update ${target.table} set balance = 40 where id = 1`,
      );
      lockAcquired.resolve();
      await release.promise;
    });

    await lockAcquired.promise;

    const plain = await target.query<BalanceRow>(
      `select balance::text as balance from ${target.table} where id = 1`,
    );
    expect(plain.rows[0]?.balance).toBe('100.00000000');

    release.resolve();
    await holder;
  });

  it('makes a second unit with SELECT ... FOR UPDATE wait for the first and read its commit', async () => {
    const lockAcquired = deferred();
    const release = deferred();

    const holder = target.unitOfWork.run(async () => {
      await runInTransaction(
        target.unitOfWork,
        `select balance from ${target.table} where id = 1 for update`,
      );
      await runInTransaction(
        target.unitOfWork,
        `update ${target.table} set balance = 55 where id = 1`,
      );
      lockAcquired.resolve();
      await release.promise;
    });

    await lockAcquired.promise;

    const waiter = target.unitOfWork.run(async () => {
      await runInTransaction(
        target.unitOfWork,
        `select balance from ${target.table} where id = 1 for update`,
      );
      const rows = await runInTransaction<BalanceRow>(
        target.unitOfWork,
        `select balance::text as balance from ${target.table} where id = 1`,
      );
      return rows.rows[0]?.balance;
    });

    // Deterministic ordering: the wait is observed in the server, not guessed.
    await target.waitForLockWait();
    release.resolve();

    await expect(waiter).resolves.toBe('55.00000000');
    await holder;

    const committed = await target.query<BalanceRow>(
      `select balance::text as balance from ${target.table} where id = 1`,
    );
    expect(committed.rows[0]?.balance).toBe('55.00000000');
  });

  it('fails with the PostgreSQL lock timeout code when the row stays locked', async () => {
    const lockAcquired = deferred();
    const release = deferred();

    const holder = target.unitOfWork.run(async () => {
      await runInTransaction(
        target.unitOfWork,
        `select balance from ${target.table} where id = 1 for update`,
      );
      lockAcquired.resolve();
      await release.promise;
    });

    await lockAcquired.promise;

    const startedAt = Date.now();
    const error = await target.unitOfWork
      .run(async () => {
        await runInTransaction(target.unitOfWork, `set local lock_timeout = '150ms'`);
        await runInTransaction(
          target.unitOfWork,
          `select balance from ${target.table} where id = 1 for update`,
        );
      })
      .then(
        () => undefined,
        (caught: unknown) => caught,
      );

    // 55P03 is `lock_not_available`: the only statement that can produce it here
    // is the blocked FOR UPDATE, so the code itself proves the lock was taken.
    expect(error).toBeInstanceOf(Error);
    expect(postgresErrorCode(error)).toBe('55P03');
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(150);

    release.resolve();
    await holder;

    const afterFailure = await target.query<BalanceRow>(
      `select balance::text as balance from ${target.table} where id = 1`,
    );
    expect(afterFailure.rows[0]?.balance).toBe('55.00000000');
  });
});
