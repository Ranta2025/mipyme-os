import { describe, expect, it } from 'vitest';
import { UnitOfWorkRollbackOnlyError } from './unit-of-work';
import { InMemoryStore, InMemoryUnitOfWork } from './testing/in-memory-unit-of-work.test-support';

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
