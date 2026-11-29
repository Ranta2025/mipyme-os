import type { AuditEntry } from '../../domain/audit';

/**
 * Driven port: the append-only audit trail (S7).
 *
 * There is no `update` and no `delete` on purpose: the interface of this port is
 * the rule, and the database refuses both statements — and TRUNCATE — anyway.
 * Counting the failures the login throttle reads is a separate port
 * (`login-throttle.repository.ts`) because it needs the locks that make the count
 * safe under a parallel burst, not just a query.
 */
export const AUDIT_REPOSITORY = Symbol('AuditRepository');

export interface AuditRepository {
  append(entry: AuditEntry): Promise<void>;
}
