import { AsyncLocalStorage } from 'node:async_hooks';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  type AmbientUnitState,
  UnitOfWork,
  markUnitFailed,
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

/** Transaction handle plus the rollback-only flag of the ambient unit. */
interface PostgresAmbientUnit extends AmbientUnitState {
  readonly transaction: PostgresTransaction;
}

export class PostgresUnitOfWork extends UnitOfWork {
  private readonly ambient = new AsyncLocalStorage<PostgresAmbientUnit>();

  constructor(private readonly database: PostgresDatabase) {
    super();
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    const ambient = this.ambient.getStore();
    if (ambient !== undefined) {
      // Nested call: join the ambient transaction. It never opens a second
      // connection, so a nested call can neither commit on its own nor deadlock
      // a pool with one connection. A rejection marks the whole unit
      // rollback-only, even if the caller swallows it.
      try {
        return await this.ambient.run(ambient, work);
      } catch (error) {
        markUnitFailed(ambient, error);
        throw error;
      }
    }

    return this.database.transaction(async (transaction) => {
      const unit: PostgresAmbientUnit = { transaction };
      const value = await this.ambient.run(unit, work);
      // Throwing here makes drizzle roll the transaction back, so a swallowed
      // nested failure discards every write instead of committing a half unit.
      throwIfUnitFailed(unit);
      return value;
    });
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
    return ambient.transaction;
  }
}
