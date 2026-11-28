/**
 * Unit of work: the kernel port that makes several writes atomic.
 *
 * A sale, its stock movement and its cash movement must land together or not at
 * all. Use cases (application layer) say "this block is one unit"; the adapter
 * that implements this port owns the transaction, the connection and the retry
 * policy. Nothing in the port mentions a client, a driver or an ORM type, so the
 * domain and the use cases never depend on PostgreSQL.
 *
 * Contract, asserted by unit tests against the in-memory fake and by integration
 * tests against PostgreSQL:
 *
 * - `run(work)` commits when `work` resolves and returns its value.
 * - `run(work)` rolls back every write when `work` rejects, and rethrows.
 * - `run()` called inside another `run()` in the same async call chain joins the
 *   ambient unit: it opens no second transaction and commits nothing on its own.
 * - A failure anywhere in the unit discards the whole unit, including work that
 *   already finished inside it.
 * - After a failure the ambient unit is gone: the next `run()` starts fresh.
 *
 * The port is not a savepoint mechanism: a nested failure is not recoverable
 * inside the unit, by design, so a use case can never "half commit" a sale.
 */
export abstract class UnitOfWork {
  abstract run<T>(work: () => Promise<T>): Promise<T>;
}
