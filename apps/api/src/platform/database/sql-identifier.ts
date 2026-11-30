/**
 * SQL identifiers built from configuration (S24).
 *
 * PostgreSQL cannot take an identifier as a query parameter, so a name read from
 * the environment has to become part of a statement. The role module quotes it
 * with `format(%I)`, and this check runs before that: a name that is not a plain
 * identifier is refused with a Spanish message, so a typo or an injected
 * fragment stops the migrate step instead of reaching the server at all.
 *
 * The limit is PostgreSQL's own: 63 bytes, one letter or underscore first. Names
 * arrive from configuration, never from a request.
 */
const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/u;

/** @throws Error when `value` is not a plain SQL identifier. */
export function assertSqlIdentifier(value: string, description: string): void {
  if (!IDENTIFIER_PATTERN.test(value)) {
    // The value itself is not echoed: it is configuration, and a message that
    // quotes it lands in logs and issue reports.
    throw new Error(
      `${description} no es un identificador SQL válido: admite letras, números y guion bajo, y empieza por letra o guion bajo (máximo 63 caracteres).`,
    );
  }
}
