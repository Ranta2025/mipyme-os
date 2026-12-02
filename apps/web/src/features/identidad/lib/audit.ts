import {
  IDENTITY_AUDIT_EVENTS,
  type AuditEvent,
  type AuditListQuery,
  type AuditLogEntry,
} from '@mipyme-os/contracts';
import { AUDIT_EVENT_LABELS, ROLE_LABELS } from './copy';

/**
 * What the audit screen of S42 derives from a row of the trail (S40).
 *
 * The API returns the bare facts — who, about whom or which branch, when, from
 * which address — and the screen is what turns them into Spanish, because the
 * same row is read by a person and not by another program. Nothing here invents
 * a fact the API did not send: a field that does not apply to an event is
 * `null` in the contract and is shown as `—` here.
 */

/** Placeholder of a datum the row does not carry. */
export const AUDIT_MISSING_VALUE = '—';

/** Who did it: the actor of the event, or `Sin sesión` when nobody was signed in. */
export function auditEntryActor(entry: AuditLogEntry): string {
  if (entry.actor === null) {
    return 'Sin sesión';
  }
  return `${entry.actor.name} (${entry.actor.username})`;
}

/** About whom or about which branch the row is: the target, the branch, or the attempted user. */
export function auditEntryAbout(entry: AuditLogEntry): string {
  if (entry.targetUser !== null) {
    return `${entry.targetUser.name} (${entry.targetUser.username})`;
  }
  if (entry.branch !== null) {
    return `Sucursal ${entry.branch.name}`;
  }
  if (entry.attemptedUsername !== null) {
    return `Usuario ${entry.attemptedUsername}`;
  }
  return AUDIT_MISSING_VALUE;
}

/** Old and new role of a role change, with the same names the user list shows. */
export function auditEntryRoleChange(entry: AuditLogEntry): string | null {
  if (entry.oldRole === null || entry.newRole === null) {
    return null;
  }
  return `${ROLE_LABELS[entry.oldRole]} → ${ROLE_LABELS[entry.newRole]}`;
}

/** Spanish label of one event of the closed set of the contract. */
export function auditEventLabel(event: AuditEvent): string {
  return AUDIT_EVENT_LABELS[event];
}

/** Every event the filters offer, in the order of the contract (S40). */
export const AUDIT_EVENT_FILTER_OPTIONS: readonly {
  readonly value: AuditEvent;
  readonly label: string;
}[] = IDENTITY_AUDIT_EVENTS.map((event) => ({ value: event, label: auditEventLabel(event) }));

/**
 * The instant of a row in the browser's time zone. `timeZone` exists so a test
 * can prove the conversion happens; the screen never passes one, so the panel
 * shows the time the person reading it would see on their own clock.
 */
export function formatAuditInstant(iso: string, timeZone?: string): string {
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat('es', {
    dateStyle: 'short',
    timeStyle: 'short',
    ...(timeZone === undefined ? {} : { timeZone }),
  }).format(instant);
}

/** The filter form of S42, before it becomes a query. */
export interface AuditFilterValues {
  /** `YYYY-MM-DD` of the first day to show, or empty for no lower bound. */
  readonly from: string;
  /** `YYYY-MM-DD` of the last day to show, or empty for no upper bound. */
  readonly to: string;
  /** Event types the person picked; empty means the API default of S41. */
  readonly events: readonly AuditEvent[];
  /** One user as actor or as target, or empty for every user. */
  readonly userId: string;
}

export const EMPTY_AUDIT_FILTERS: AuditFilterValues = {
  from: '',
  to: '',
  events: [],
  userId: '',
};

/** Whether the form would narrow the list at all. */
export function auditFiltersActive(filters: AuditFilterValues): boolean {
  return (
    filters.from.trim() !== '' ||
    filters.to.trim() !== '' ||
    filters.events.length > 0 ||
    filters.userId.trim() !== ''
  );
}

/**
 * `from` and `to` are instants and both bounds are inclusive (S40), so one
 * picked day becomes the whole day in the browser's time zone: its first
 * millisecond for `from` and its last one for `to`.
 */
function dayInstant(date: string, endOfDay: boolean): string | undefined {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (parts === null) {
    return undefined;
  }
  const year = Number(parts[1]);
  const month = Number(parts[2]);
  const day = Number(parts[3]);
  const instant = endOfDay
    ? new Date(year, month - 1, day, 23, 59, 59, 999)
    : new Date(year, month - 1, day, 0, 0, 0, 0);
  return Number.isNaN(instant.getTime()) ? undefined : instant.toISOString();
}

/**
 * The query of S40 built from the form. An empty form sends no query at all, so
 * the list keeps the API default that hides `attempt_throttled` (S41); picking
 * event types replaces that default, which is how the hidden event is shown.
 */
export function auditListQuery(filters: AuditFilterValues): AuditListQuery {
  const query: {
    from?: string;
    to?: string;
    events?: readonly AuditEvent[];
    userId?: string;
  } = {};
  const from = dayInstant(filters.from, false);
  if (from !== undefined) {
    query.from = from;
  }
  const to = dayInstant(filters.to, true);
  if (to !== undefined) {
    query.to = to;
  }
  if (filters.events.length > 0) {
    query.events = [...filters.events];
  }
  if (filters.userId.trim() !== '') {
    query.userId = filters.userId.trim();
  }
  return query;
}
