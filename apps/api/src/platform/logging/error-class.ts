/**
 * The class of a thrown value, and the only thing about it that is safe to log
 * (S6, S24).
 *
 * A framework or driver message can quote the request itself: Express's body
 * parser puts the malformed JSON — password included — inside its `SyntaxError`,
 * and the drizzle adapter wraps the SQL and its parameters, so a password hash or
 * a session token hash travels in `Failed query: … params: …`. The class says what
 * kind of failure it was and cannot carry a secret; the SQLSTATE
 * (`postgresErrorCode`) says what the database rejected. Nothing else of the
 * thrown value reaches a log line or an answer.
 */
export function errorClassOf(value: unknown): string {
  if (value instanceof Error) {
    return value.constructor.name || value.name || 'Error';
  }
  return value === null ? 'null' : typeof value;
}
