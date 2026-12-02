import {
  AUDIT_PAGE_DEFAULT_LIMIT,
  AUDIT_PAGE_MAX_LIMIT,
  IDENTITY_AUDIT_EVENTS,
  type AuditEvent,
  type FieldError,
} from '@mipyme-os/contracts';
import { ApiErrorException } from '../../../platform/http/api-error.exception';
import { VALIDATION_ERROR } from '../../../platform/http/error-envelope';
import { decodeAuditCursor, type AuditCursor } from '../domain/audit-cursor';
import { normalizeUuidValue } from '../domain/uuid';

/**
 * Query of `GET /api/v1/audit` (S40), read from the URL.
 *
 * The contract's limits are the default and the cap of the page: `limit` is
 * clamped to at most `AUDIT_PAGE_MAX_LIMIT`, so asking for more rows never turns
 * into an unbounded read. Everything else that cannot be understood is a `400`
 * with a Spanish message: an unreadable cursor answered as an empty page would
 * look like the end of the trail.
 *
 * The event names are the closed set of the contracts; the decision of leaving
 * `attempt_throttled` out by default belongs to the use case, which knows the
 * hidden list (S41).
 */
export const AUDIT_QUERY_MESSAGES = {
  dateInvalid: 'La fecha no es válida.',
  eventInvalid: 'El tipo de evento no es válido.',
  userInvalid: 'El identificador de usuario no es válido.',
  cursorInvalid: 'El cursor de la página no es válido.',
} as const;

export interface AuditListQueryInput {
  readonly from?: Date;
  readonly to?: Date;
  readonly events?: readonly AuditEvent[];
  readonly userId?: string;
  readonly cursor?: AuditCursor;
  readonly limit: number;
}

function first(value: unknown): string | undefined {
  const candidate: unknown = Array.isArray(value) ? (value as unknown[])[0] : value;
  if (typeof candidate !== 'string') {
    return undefined;
  }
  const trimmed = candidate.trim();
  return trimmed === '' ? undefined : trimmed;
}

function raw(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map((entry) => (typeof entry === 'string' ? entry : '')).join(',');
  }
  return typeof value === 'string' ? value : '';
}

function rejected(field: string, message: string): never {
  const fieldErrors: readonly FieldError[] = [{ field, message }];
  throw new ApiErrorException(400, VALIDATION_ERROR, [message], fieldErrors);
}

function instant(value: string, field: 'from' | 'to'): Date {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    rejected(field, AUDIT_QUERY_MESSAGES.dateInvalid);
  }
  return parsed;
}

function pageLimit(value: unknown): number {
  const rawLimit = first(value);
  if (rawLimit === undefined) {
    return AUDIT_PAGE_DEFAULT_LIMIT;
  }
  const parsed = Number(rawLimit);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return AUDIT_PAGE_DEFAULT_LIMIT;
  }
  return Math.min(parsed, AUDIT_PAGE_MAX_LIMIT);
}

function eventTypes(value: unknown): readonly AuditEvent[] | undefined {
  const names = raw(value)
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  if (names.length === 0) {
    return undefined;
  }
  const known = IDENTITY_AUDIT_EVENTS as readonly string[];
  if (names.some((name) => !known.includes(name))) {
    rejected('events', AUDIT_QUERY_MESSAGES.eventInvalid);
  }
  return names as readonly AuditEvent[];
}

export function parseAuditListQuery(query: unknown): AuditListQueryInput {
  const source =
    typeof query === 'object' && query !== null ? (query as Record<string, unknown>) : {};

  const fromValue = first(source['from']);
  const toValue = first(source['to']);
  const userValue = first(source['userId']);
  const cursorValue = first(source['cursor']);

  const userId = userValue === undefined ? undefined : normalizeUuidValue(userValue);
  if (userValue !== undefined && userId === undefined) {
    rejected('userId', AUDIT_QUERY_MESSAGES.userInvalid);
  }
  const cursor = cursorValue === undefined ? undefined : decodeAuditCursor(cursorValue);
  if (cursorValue !== undefined && cursor === undefined) {
    rejected('cursor', AUDIT_QUERY_MESSAGES.cursorInvalid);
  }

  return {
    from: fromValue === undefined ? undefined : instant(fromValue, 'from'),
    to: toValue === undefined ? undefined : instant(toValue, 'to'),
    events: eventTypes(source['events']),
    userId,
    cursor,
    limit: pageLimit(source['limit']),
  };
}
