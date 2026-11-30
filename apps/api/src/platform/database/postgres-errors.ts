/**
 * PostgreSQL failure codes, safe to put in a log line (S24).
 *
 * The drizzle adapter wraps the driver error, so the SQLSTATE of the server
 * usually lives in `error.cause.code` (decision 0001) and, for a raw driver
 * error, in `error.code`. A Node system error also carries a `code`
 * (`ECONNREFUSED`, `ETIMEDOUT`), which is not a SQLSTATE and is not what an
 * operator of a database failure needs: a SQLSTATE is always five characters
 * from `[0-9A-Z]` (`23505` unique violation, `55P03` lock not available,
 * `57P01` admin shutdown), and that shape is what this module accepts.
 *
 * Why a code and not the message: the wrapper's message quotes the SQL and every
 * parameter — the password hash, the session token hash (S6) — while a SQLSTATE
 * is a fixed, documented value from the catalog. It tells an operator what failed
 * without carrying a single byte of the request or of the data.
 */
const SQLSTATE_PATTERN = /^[0-9A-Z]{5}$/u;

function codeOf(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || !('code' in value)) {
    return undefined;
  }
  const code = (value as { code?: unknown }).code;
  return typeof code === 'string' && SQLSTATE_PATTERN.test(code) ? code : undefined;
}

/** The SQLSTATE of a failed statement, wrapped or not; `undefined` when there is none. */
export function postgresErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  return codeOf((error as { cause?: unknown }).cause) ?? codeOf(error);
}
