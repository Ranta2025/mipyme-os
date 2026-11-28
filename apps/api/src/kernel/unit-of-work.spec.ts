import { describe, expect, it } from 'vitest';
import { UnitOfWorkClosedError, UnitOfWorkRollbackOnlyError } from './unit-of-work';
import { InMemoryStore, InMemoryUnitOfWork } from './testing/in-memory-unit-of-work.test-support';

/** Resolves only when the test says so: keeps the late work deterministic. */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/**
 * Contract of the kernel `UnitOfWork` port.
 *
 * The same observable promises are asserted here (with the in-memory fake) and
 * in the integration suite against PostgreSQL, where the transaction is real:
 * a unit either commits completely or leaves nothing behind, and a nested call
 * joins the ambient unit instead of opening a second one.
 */
describe('UnitOfWork contract', () => {
  it('returns the value of the work and keeps its writes', async () => {
    const store = new InMemoryStore();
    const unitOfWork = new InMemoryUnitOfWork([store]);

    const result = await unitOfWork.run(() => {
      store.set('sale', '10.00');
      return Promise.resolve('committed');
    });

    expect(result).toBe('committed');
    expect(store.get('sale')).toBe('10.00');
  });

  it('discards every write when the work throws and rethrows the error', async () => {
    const store = new InMemoryStore();
    const unitOfWork = new InMemoryUnitOfWork([store]);
    const failure = new Error('failure');

    await expect(
      unitOfWork.run(() => {
        store.set('sale', '10.00');
        return Promise.reject(failure);
      }),
    ).rejects.toBe(failure);

    expect(store.get('sale')).toBeUndefined();
  });

  it('joins the ambient unit when run() is called inside another run()', async () => {
    const store = new InMemoryStore();
    const unitOfWork = new InMemoryUnitOfWork([store]);

    await unitOfWork.run(async () => {
      store.set('outer', 'a');
      await unitOfWork.run(() => {
        store.set('inner', 'b');
        return Promise.resolve();
      });
      expect(store.get('inner')).toBe('b');
    });

    expect(store.get('outer')).toBe('a');
    expect(store.get('inner')).toBe('b');
    expect(store.snapshotCount).toBe(1);
  });

  it('rolls back the whole unit when the nested work fails', async () => {
    const store = new InMemoryStore();
    const unitOfWork = new InMemoryUnitOfWork([store]);

    await expect(
      unitOfWork.run(async () => {
        store.set('outer', 'a');
        await unitOfWork.run(() => {
          store.set('inner', 'b');
          return Promise.reject(new Error('nested failure'));
        });
      }),
    ).rejects.toThrow('nested failure');

    expect(store.get('outer')).toBeUndefined();
    expect(store.get('inner')).toBeUndefined();
  });

  it('rolls back the whole unit when the outer work throws after a nested run succeeded', async () => {
    const store = new InMemoryStore();
    const unitOfWork = new InMemoryUnitOfWork([store]);

    await expect(
      unitOfWork.run(async () => {
        await unitOfWork.run(() => {
          store.set('inner', 'b');
          return Promise.resolve();
        });
        throw new Error('outer failure');
      }),
    ).rejects.toThrow('outer failure');

    expect(store.get('inner')).toBeUndefined();
  });

  it('rejects the whole unit when the outer work swallows a nested failure and resolves', async () => {
    const store = new InMemoryStore();
    const unitOfWork = new InMemoryUnitOfWork([store]);
    const nestedFailure = new Error('nested failure');
    let outerResolved = false;

    const error = await unitOfWork
      .run(async () => {
        store.set('outer', 'a');
        await unitOfWork
          .run(() => {
            store.set('inner', 'b');
            return Promise.reject(nestedFailure);
          })
          .catch(() => undefined);
        outerResolved = true;
      })
      .catch((caught: unknown) => caught);

    // The outer work did finish; the unit still discards everything.
    expect(outerResolved).toBe(true);
    expect(error).toBeInstanceOf(UnitOfWorkRollbackOnlyError);
    expect((error as Error).cause).toBe(nestedFailure);
    expect(store.get('outer')).toBeUndefined();
    expect(store.get('inner')).toBeUndefined();
    expect(store.snapshotCount).toBe(1);
  });

  it('rejects the whole unit when an intermediate level swallows a nested failure', async () => {
    const store = new InMemoryStore();
    const unitOfWork = new InMemoryUnitOfWork([store]);
    const nestedFailure = new Error('nested failure');

    // The failure sits one level below the code that swallows it: `intermediate`
    // joins the ambient unit and rejects, and the outer work catches that
    // rejection and resolves anyway.
    const intermediate = async (): Promise<void> => {
      await unitOfWork.run(() => {
        store.set('deep', 'c');
        return Promise.reject(nestedFailure);
      });
    };

    const error = await unitOfWork
      .run(async () => {
        store.set('outer', 'a');
        await intermediate().catch(() => undefined);
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UnitOfWorkRollbackOnlyError);
    expect((error as Error).cause).toBe(nestedFailure);
    expect(store.get('outer')).toBeUndefined();
    expect(store.get('deep')).toBeUndefined();
  });

  it('starts a fresh unit after a rollback-only unit was swallowed', async () => {
    const store = new InMemoryStore();
    const unitOfWork = new InMemoryUnitOfWork([store]);

    await expect(
      unitOfWork.run(async () => {
        await unitOfWork
          .run(() => Promise.reject(new Error('nested failure')))
          .catch(() => undefined);
      }),
    ).rejects.toBeInstanceOf(UnitOfWorkRollbackOnlyError);

    await unitOfWork.run(() => {
      store.set('after', 'ok');
      return Promise.resolve();
    });

    expect(store.get('after')).toBe('ok');
    expect(store.snapshotCount).toBe(2);
  });

  it('rejects a late nested run that writes and then fails, and leaves no row (scenario C)', async () => {
    const store = new InMemoryStore();
    const unitOfWork = new InMemoryUnitOfWork([store]);
    const gate = deferred();
    const lateFailure = new Error('late failure');
    let lateRun: Promise<unknown> = Promise.resolve();

    await unitOfWork.run(() => {
      store.set('outer', 'a');
      // Started inside the unit but resumed after it finished: the leftover
      // async context still holds the closed unit, exactly like a task that
      // outlived the request that opened the transaction.
      lateRun = (async () => {
        await gate.promise;
        return await unitOfWork.run(() => {
          store.set('late', 'c');
          return Promise.reject(lateFailure);
        });
      })();
      return Promise.resolve();
    });

    const outcome = lateRun.catch((caught: unknown) => caught);
    gate.resolve();
    const error = await outcome;

    expect(store.get('late')).toBeUndefined();
    expect(store.get('outer')).toBe('a');
    // No second transaction: the late call did not open a fresh one.
    expect(store.snapshotCount).toBe(1);
    expect(error).toBeInstanceOf(UnitOfWorkClosedError);
    expect(error).not.toBe(lateFailure);
  });

  it('rejects a late nested run that only writes, and leaves no row (scenario D)', async () => {
    const store = new InMemoryStore();
    const unitOfWork = new InMemoryUnitOfWork([store]);
    const gate = deferred();
    let lateRun: Promise<unknown> = Promise.resolve();

    await unitOfWork.run(() => {
      store.set('outer', 'a');
      lateRun = (async () => {
        await gate.promise;
        return await unitOfWork.run(() => {
          store.set('late', 'd');
          return Promise.resolve();
        });
      })();
      return Promise.resolve();
    });

    const outcome = lateRun.catch((caught: unknown) => caught);
    gate.resolve();
    const error = await outcome;

    expect(store.get('late')).toBeUndefined();
    expect(store.get('outer')).toBe('a');
    expect(store.snapshotCount).toBe(1);
    expect(error).toBeInstanceOf(UnitOfWorkClosedError);
  });

  it('closes the unit on rollback too, so a late run from its context rejects', async () => {
    const store = new InMemoryStore();
    const unitOfWork = new InMemoryUnitOfWork([store]);
    const gate = deferred();
    let lateRun: Promise<unknown> = Promise.resolve();

    await expect(
      unitOfWork.run(() => {
        store.set('outer', 'a');
        lateRun = (async () => {
          await gate.promise;
          return await unitOfWork.run(() => {
            store.set('late', 'r');
            return Promise.resolve();
          });
        })();
        throw new Error('outer failure');
      }),
    ).rejects.toThrow('outer failure');

    const outcome = lateRun.catch((caught: unknown) => caught);
    gate.resolve();
    const error = await outcome;

    expect(store.get('late')).toBeUndefined();
    expect(store.get('outer')).toBeUndefined();
    expect(store.snapshotCount).toBe(1);
    expect(error).toBeInstanceOf(UnitOfWorkClosedError);
  });

  it('rejects a joined run whose work finishes after the unit already closed', async () => {
    const store = new InMemoryStore();
    const unitOfWork = new InMemoryUnitOfWork([store]);
    const gate = deferred();
    let joinedRun: Promise<string> = Promise.resolve('');

    await unitOfWork.run(() => {
      // Joins the open unit; its work only finishes once the unit is gone, so it
      // must not report a success that the commit never included.
      joinedRun = unitOfWork.run(async () => {
        await gate.promise;
        return 'late';
      });
      return Promise.resolve();
    });

    const outcome = joinedRun.catch((caught: unknown) => caught);
    gate.resolve();
    const error = await outcome;

    expect(error).toBeInstanceOf(UnitOfWorkClosedError);
  });

  it('keeps accepting fresh units after a late run was rejected', async () => {
    const store = new InMemoryStore();
    const unitOfWork = new InMemoryUnitOfWork([store]);
    const gate = deferred();
    let lateRun: Promise<unknown> = Promise.resolve();

    await unitOfWork.run(() => {
      lateRun = (async () => {
        await gate.promise;
        return await unitOfWork.run(() => {
          store.set('late', 'd');
          return Promise.resolve();
        });
      })();
      return Promise.resolve();
    });

    const outcome = lateRun.catch((caught: unknown) => caught);
    gate.resolve();

    expect(await outcome).toBeInstanceOf(UnitOfWorkClosedError);
    expect(store.get('late')).toBeUndefined();

    // A fresh context is a new unit: it still works and commits.
    await unitOfWork.run(() => {
      store.set('after', 'ok');
      return Promise.resolve();
    });

    expect(store.get('after')).toBe('ok');
    expect(store.snapshotCount).toBe(2);
  });

  it('starts a fresh unit after a failure', async () => {
    const store = new InMemoryStore();
    const unitOfWork = new InMemoryUnitOfWork([store]);

    await expect(unitOfWork.run(() => Promise.reject(new Error('failure')))).rejects.toThrow(
      'failure',
    );

    await unitOfWork.run(() => {
      store.set('after', 'ok');
      return Promise.resolve();
    });

    expect(store.get('after')).toBe('ok');
    expect(store.snapshotCount).toBe(2);
  });
});
