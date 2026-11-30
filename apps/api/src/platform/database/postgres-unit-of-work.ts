import { AsyncLocalStorage } from 'node:async_hooks';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import {
  type AmbientUnitState,
  UnitOfWork,
  markUnitClosed,
  markUnitFailed,
  throwIfUnitClosed,
  throwIfUnitFailed,
} from '../../kernel/unit-of-work';

/**
 * PostgreSQL adapter of the kernel `UnitOfWork` port (see
 * `docs/decisiones/0001-persistencia.md` for why Drizzle and not Prisma).
 *
 * The transaction is kept in an `AsyncLocalStorage`, so repositories in the
 * infrastructure layer join the ambient transaction through
 * `currentTransaction()` instead of receiving it as a parameter. That keeps the
 * drizzle type out of the domain, out of the use cases and out of the port: a
 * use case writes `await unitOfWork.run(() => this.sell(...))` and nothing else.
 *
 * The ambient state also carries the rollback-only flag: a nested rejection marks
 * the unit, so the outer `run()` rolls back and rejects even when the caller
 * caught the error and resolved. Without it, a use case that swallowed a nested
 * failure would commit half the unit.
 *
 * It also carries the closed flag, set as soon as the outermost `run()` settles.
 * The async context survives the transaction, so without it a task that outlived
 * the request kept writing through `currentTransaction()` on a released pooled
 * connection, in autocommit: the row landed and nothing was rolled back. Both
 * `currentTransaction()` and a nested `run()` now reject with
 * `UnitOfWorkClosedError` instead. A handle obtained from `currentTransaction()`
 * *before* the unit closed and kept afterwards cannot be intercepted here: it is
 * the driver's own object, and wrapping it would only cover the calls that go
 * through the wrapper. That path stays a caller error, documented in the port.
 *
 * This adapter, not drizzle, owns the pooled connection of a unit (S23, S34).
 * `NodePgSession.transaction` runs `begin` **before** the `try` whose `finally`
 * releases the client, so a connection that dies at exactly that moment is never
 * given back: one lost slot per death, and after `max` of them the pool never
 * serves another request until the API is restarted. Here the client is acquired
 * first and released in one `finally` that covers `begin`, the body, the commit
 * and the rollback.
 */
export type PostgresDatabase = NodePgDatabase<Record<string, never>>;

/** The drizzle handle of the ambient transaction; infrastructure-only type. */
export type PostgresTransaction = Parameters<Parameters<PostgresDatabase['transaction']>[0]>[0];

/** A repository was used outside a unit of work. */
export class MissingTransactionError extends Error {
  constructor() {
    super(
      'Se intentó usar el repositorio fuera de una unidad de trabajo: envolvlo en unitOfWork.run().',
    );
    this.name = 'MissingTransactionError';
  }
}

/** Transaction handle plus the failure and closed flags of the ambient unit. */
interface PostgresAmbientUnit extends AmbientUnitState {
  readonly transaction: PostgresTransaction;
}

export class PostgresUnitOfWork extends UnitOfWork {
  private readonly ambient = new AsyncLocalStorage<PostgresAmbientUnit>();

  constructor(private readonly pool: pg.Pool) {
    super();
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    const ambient = this.ambient.getStore();
    if (ambient !== undefined) {
      // A leftover async context of a finished unit: reject instead of joining a
      // transaction that no longer exists. Never open a fresh one from here, or
      // the write would escape the unit it belongs to.
      throwIfUnitClosed(ambient);
      // Nested call: join the ambient transaction. It never opens a second
      // connection, so a nested call can neither commit on its own nor deadlock
      // a pool with one connection. A rejection marks the whole unit
      // rollback-only, even if the caller swallows it.
      try {
        const value = await this.ambient.run(ambient, work);
        // The unit can finish while the joined work is still pending; resolving
        // here would report a commit that never included this work.
        throwIfUnitClosed(ambient);
        return value;
      } catch (error) {
        markUnitFailed(ambient, error);
        throw error;
      }
    }

    // The connection is ours from `connect()` to `release()`, so a `begin` that
    // fails gives its slot back instead of leaking it (S23, S34).
    const client = await this.pool.connect();
    try {
      // A drizzle handle over this one client: on a client (not the pool) its
      // `transaction()` does not release anything, and `PostgresUnitOfWork` does.
      return await drizzle(client).transaction(async (transaction) => {
        const unit: PostgresAmbientUnit = { transaction, closed: false };
        try {
          const value = await this.ambient.run(unit, work);
          // Throwing here makes drizzle roll the transaction back, so a swallowed
          // nested failure discards every write instead of committing a half unit.
          throwIfUnitFailed(unit);
          return value;
        } finally {
          // Closed before the driver commits or rolls back: nothing else may use
          // this unit from now on, and the flag reaches the leftover contexts.
          markUnitClosed(unit);
        }
      });
    } finally {
      // A connection that died is removed by the pool on release, so a killed
      // connection costs one failed unit and not one pool slot.
      client.release();
    }
  }

  /**
   * The ambient transaction, for repositories of the infrastructure layer.
   * Never called from `domain/` or `application/`: those depend on the port.
   */
  currentTransaction(): PostgresTransaction {
    const ambient = this.ambient.getStore();
    if (ambient === undefined) {
      throw new MissingTransactionError();
    }
    // Every statement of a repository passes through here, so this is the gate
    // that keeps a late write out of the released connection.
    throwIfUnitClosed(ambient);
    return ambient.transaction;
  }
}
