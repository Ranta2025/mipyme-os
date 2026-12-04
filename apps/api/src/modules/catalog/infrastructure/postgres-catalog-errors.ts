import { postgresErrorCode } from '../../../platform/database/postgres-errors';

/**
 * The one SQLSTATE the catalog adapters need (S8-S11).
 *
 * The platform publishes `postgresErrorCode` — the drizzle adapter wraps the
 * driver error, so the code of the server lives in `error.cause.code` (decision
 * 0001) — and every catalog table decides its uniqueness rules with an index, so
 * `23505` is exactly the answer "the business already has this name, SKU, code or
 * pair". Keeping the predicate here, next to the adapters that use it, means the
 * platform module does not grow a helper for one caller.
 */
export function isUniqueViolation(error: unknown): boolean {
  return postgresErrorCode(error) === '23505';
}
