/**
 * Whether a unit of work failed because the database was **busy**, not because
 * it was broken (S23, S34).
 *
 * A burst that keeps every pooled connection of the process busy makes the
 * checkout of the pool expire with an `Error` that carries no SQLSTATE at all
 * (`pg-pool` raises `timeout exceeded when trying to connect` when
 * `connectionTimeoutMillis` runs out with the queue still full). That failure is
 * the shape of the burst, not a defect: on the login and own-password paths it
 * is answered as a refusal (429), while a database that is really not there
 * (refused connection, unknown host, server shutting down, a missing table) keeps
 * answering the 500 envelope of S34.
 *
 * The list is deliberately a whitelist and it lives next to the `UnitOfWork`
 * port, because "the database could not serve this unit because it is busy" is a
 * property of the port, not of a feature. The kernel cannot import the driver, so
 * the SQLSTATE is read from the shape the adapter exposes (`code`, or `cause.code`
 * of the error drizzle wraps around a failed statement) and the checkout timeout
 * is matched by its message, which is the only thing `pg-pool` gives.
 */

/** SQLSTATEs of a busy server: the statement could be retried, nothing is broken. */
const CONTENTION_SQLSTATES: ReadonlySet<string> = new Set([
  // serialization_failure: the transaction lost a serializable conflict.
  '40001',
  // deadlock_detected: the server killed one side of a lock cycle.
  '40P01',
  // lock_not_available: a `lock_timeout` expired before the lock was granted.
  '55P03',
]);

/** What `pg-pool` throws when every connection is checked out past the timeout. */
const POOL_CHECKOUT_TIMEOUT = 'timeout exceeded when trying to connect';

/** SQLSTATE of a driver error, also when drizzle wrapped it as `cause`. */
function sqlStateOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const cause = (error as { cause?: unknown }).cause;
  if (typeof cause === 'object' && cause !== null && 'code' in cause) {
    const code = (cause as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  const direct = (error as { code?: unknown }).code;
  return typeof direct === 'string' ? direct : undefined;
}

export function isDatabaseContention(error: unknown): boolean {
  const code = sqlStateOf(error);
  if (code !== undefined && CONTENTION_SQLSTATES.has(code)) {
    return true;
  }
  return error instanceof Error && error.message.includes(POOL_CHECKOUT_TIMEOUT);
}
