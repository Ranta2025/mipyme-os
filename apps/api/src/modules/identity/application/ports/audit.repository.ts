import type { AuditEntry } from '../../domain/audit';

/**
 * Driven port: the append-only audit trail (S7) and the failure count the login
 * throttle reads from it (S3).
 *
 * There is no `update` and no `delete` on purpose: the interface of this port is
 * the rule, and the database refuses both statements anyway.
 */
export const AUDIT_REPOSITORY = Symbol('AuditRepository');

export interface LoginFailureQuery {
  /** Normalized username of the attempt being made. */
  readonly username: string;
  /** Address the attempt comes from. */
  readonly address: string;
  /** Failures at or after this instant are counted. */
  readonly since: Date;
}

export interface AuditRepository {
  append(entry: AuditEntry): Promise<void>;
  /** Failures recorded for this username **or** from this address since `since`. */
  countRecentFailedLogins(query: LoginFailureQuery): Promise<number>;
}
