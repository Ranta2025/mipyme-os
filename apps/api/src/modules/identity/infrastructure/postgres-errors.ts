/**
 * PostgreSQL failure codes the adapters translate into domain errors.
 *
 * The drizzle adapter wraps the driver error, so the SQLSTATE of the server lives
 * in `error.cause.code` (decision 0001): `23505` is a unique violation and
 * `55P03` a lock that could not be taken.
 */
export function postgresErrorCode(error: unknown): string | undefined {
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

/** True for a unique constraint (or unique index) violation. */
export function isUniqueViolation(error: unknown): boolean {
  return postgresErrorCode(error) === '23505';
}
