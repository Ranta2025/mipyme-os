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
 * - Once the outermost `run()` settles (commit or rollback) the ambient unit is
 *   closed, even though the async context that carried it keeps living. Using it
 *   from there is a bug, not a new unit: `currentTransaction()` (or whatever
 *   hands repositories their transaction) throws `UnitOfWorkClosedError`, and a
 *   nested `run()` rejects with it instead of opening a fresh transaction or
 *   reporting a commit it never got. A joined `run()` whose work only finishes
 *   after the unit closed also rejects, because its writes are not part of the
 *   unit any more. Calls made from a fresh context are unaffected: they get a
 *   new unit. Only the handles the adapter itself hands out are guarded; a
 *   driver handle captured earlier and used afterwards cannot be intercepted
 *   without wrapping the driver type, so it stays out of the port's contract.
 * - Once anything inside the unit fails, the unit is rollback-only. Catching the
 *   rejection and resolving anyway does not recover it: the outermost `run()`
 *   rejects with `UnitOfWorkRollbackOnlyError`, whose `cause` is the first
 *   failure, and nothing is committed. That holds even when the rejection is
 *   swallowed one level up from the failing call (`outer -> intermediate ->
 *   nested`), because the flag lives in the ambient unit, not in the call site.
 * - After a failure the ambient unit is gone: the next `run()` starts fresh.
 *
 * The port is not a savepoint mechanism: a nested failure is not recoverable
 * inside the unit, by design, so a use case can never "half commit" a sale.
 */
export abstract class UnitOfWork {
  abstract run<T>(work: () => Promise<T>): Promise<T>;
}

/**
 * The unit failed somewhere inside it and cannot commit any more.
 *
 * The adapter throws it from the outermost `run()` when inner work failed but
 * the rejection was swallowed, so a caller that expected a clean commit gets an
 * error instead of a silent partial unit. `.cause` is the first failure.
 */
export class UnitOfWorkRollbackOnlyError extends Error {
  constructor(cause: unknown) {
    super(
      'The unit of work is rollback-only: a call inside it failed and the error was caught, ' +
        'so nothing was committed. Wrap the whole operation in a single unitOfWork.run() ' +
        'and let the failure propagate.',
      { cause },
    );
    this.name = 'UnitOfWorkRollbackOnlyError';
  }
}

/**
 * The ambient unit already finished, and something kept using it.
 *
 * The outermost `run()` committed or rolled back, but the async context that
 * carried the unit outlived it (a fire-and-forget task, a timer, a callback that
 * resolved later). Writes from there land outside the unit — on a released
 * connection, in autocommit — so the adapters refuse instead of pretending the
 * work is still inside one transaction.
 */
export class UnitOfWorkClosedError extends Error {
  constructor() {
    super(
      'La unidad de trabajo ya terminó (commit o rollback) y no se puede usar más: el contexto ' +
        'asíncrono que la sostiene sobrevivió a su run(). Nada de lo que se ejecute desde ahí ' +
        'entra en la unidad ni se puede confirmar. Abrí un nuevo unitOfWork.run() desde el ' +
        'contexto que corresponde a esa tarea.',
    );
    this.name = 'UnitOfWorkClosedError';
  }
}

/**
 * Ambient state of one open unit, kept by the adapters next to their transaction
 * handle in an async context. Shared so both adapters enforce the same rule.
 */
export interface AmbientUnitState {
  /** First failure observed inside the unit; `undefined` while it can commit. */
  failure?: unknown;
  /** Set once the outermost `run()` settles: commit or rollback. */
  closed: boolean;
}

/** Marks the ambient unit rollback-only, keeping the first failure as its cause. */
export function markUnitFailed(state: AmbientUnitState, failure: unknown): void {
  if (state.failure === undefined) {
    state.failure = failure;
  }
}

/** Rejects the resolved unit when something inside it already failed. */
export function throwIfUnitFailed(state: AmbientUnitState): void {
  if (state.failure !== undefined) {
    throw new UnitOfWorkRollbackOnlyError(state.failure);
  }
}

/** Closes the ambient unit: its outermost `run()` is finishing, one way or another. */
export function markUnitClosed(state: AmbientUnitState): void {
  state.closed = true;
}

/** Rejects any use of a unit that already finished, so it never writes outside it. */
export function throwIfUnitClosed(state: AmbientUnitState): void {
  if (state.closed) {
    throw new UnitOfWorkClosedError();
  }
}
