import { AsyncLocalStorage } from 'node:async_hooks';
import { UnitOfWork } from '../unit-of-work';

/**
 * In-memory fakes for use case tests: no Nest container, no PostgreSQL, no
 * Docker. They implement the kernel `UnitOfWork` contract so a use case test can
 * assert "a failing sale leaves the stock and the cash unchanged" in
 * milliseconds, while the PostgreSQL adapter is proven separately against a real
 * database.
 */

/** A store that can be snapshotted and restored by the fake unit of work. */
export interface TransactionalStore {
  /** Copies the current state; called once per outermost unit. */
  snapshot(): Map<string, string>;
  /** Puts the state back, discarding every write of the failed unit. */
  restore(state: ReadonlyMap<string, string>): void;
}

/** Minimal key/value store used as the write target of a use case test. */
export class InMemoryStore implements TransactionalStore {
  private state = new Map<string, string>();
  private snapshots = 0;

  get snapshotCount(): number {
    return this.snapshots;
  }

  get(key: string): string | undefined {
    return this.state.get(key);
  }

  set(key: string, value: string): void {
    this.state.set(key, value);
  }

  entries(): ReadonlyMap<string, string> {
    return this.state;
  }

  snapshot(): Map<string, string> {
    this.snapshots += 1;
    return new Map(this.state);
  }

  restore(state: ReadonlyMap<string, string>): void {
    this.state = new Map(state);
  }
}

/**
 * The fake keeps the ambient unit in an async context, exactly like the
 * PostgreSQL adapter: the nested call sees the ambient unit and joins it instead
 * of capturing a second snapshot.
 */
export class InMemoryUnitOfWork extends UnitOfWork {
  private readonly ambient = new AsyncLocalStorage<true>();

  constructor(private readonly stores: readonly TransactionalStore[] = []) {
    super();
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.ambient.getStore() === true) {
      return this.ambient.run(true, work);
    }

    const snapshots = this.stores.map((store) => store.snapshot());
    try {
      return await this.ambient.run(true, work);
    } catch (error) {
      this.stores.forEach((store, index) => {
        const state = snapshots[index];
        if (state !== undefined) {
          store.restore(state);
        }
      });
      throw error;
    }
  }
}
