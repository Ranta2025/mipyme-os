import type { AuditEvent, AuditListQuery, AuditLogEntry, UserSummary } from '@mipyme-os/contracts';
import { useEffect, useRef, useState, type FormEvent, type JSX } from 'react';
import { Link } from 'react-router';
import {
  createAuditClient,
  createUserManagementClient,
  type AuditClient,
  type UserManagementClient,
} from '../../../shared/api/identity-client';
import { useSession } from '../../../shared/session/session-provider';
import { Button } from '../../../shared/ui/button';
import {
  AUDIT_EVENT_FILTER_OPTIONS,
  AUDIT_MISSING_VALUE,
  EMPTY_AUDIT_FILTERS,
  auditEntryAbout,
  auditEntryActor,
  auditEntryRoleChange,
  auditEventLabel,
  auditFiltersActive,
  auditListQuery,
  formatAuditInstant,
  type AuditFilterValues,
} from '../lib/audit';
import {
  AUDIT_EMPTY_MESSAGE,
  AUDIT_EMPTY_NO_FILTERS_MESSAGE,
  AUDIT_FIELD_LABELS,
  AUDIT_FILTER_LABELS,
  AUDIT_HIDDEN_EVENTS_NOTE,
  AUDIT_LOADING_MESSAGE,
  AUDIT_LOAD_MORE_LABEL,
} from '../lib/copy';
import { managementErrorMessage } from '../lib/errors';
import { canViewAudit } from '../lib/permissions';
import { FormField } from '../ui/form-field';
import { NoPermission } from '../ui/no-permission';
import { SelectField, type SelectOption } from '../ui/select-field';

const DEFAULT_CLIENT = createAuditClient();
const DEFAULT_USERS_CLIENT = createUserManagementClient();

type TrailAnswer =
  | { readonly status: 'error'; readonly message: string }
  | {
      readonly status: 'ready';
      readonly entries: readonly AuditLogEntry[];
      readonly nextCursor: string | null;
    };

/**
 * What the list shows: the answer of the request on screen, or the loading
 * state derived from it during render (S42).
 */
type TrailState = { readonly status: 'loading' } | TrailAnswer;

/**
 * The request the list belongs to: the filters that were applied plus the retry
 * counter. Comparing it while rendering is what keeps a late answer of another
 * request out (S31), so starting a read never has to write state.
 */
interface TrailRequest {
  readonly applied: AuditFilterValues;
  readonly reloadToken: number;
}

/** The answer of the list, stamped with the request that asked for it. */
interface StampedTrail extends TrailRequest {
  readonly answer: TrailAnswer;
}

type MoreState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string };

/** The state of the last "Cargar más", stamped with the request it belongs to. */
interface StampedMore extends TrailRequest {
  readonly state: MoreState;
}

/** Whether an answer was asked for by the request the screen is showing now. */
function belongsTo(answer: TrailRequest, request: TrailRequest): boolean {
  return answer.applied === request.applied && answer.reloadToken === request.reloadToken;
}

export interface AuditoriaPageProps {
  /** Injectable transport of the read-only trail (`GET /api/v1/audit`). */
  readonly client?: AuditClient;
  /** The user list, only to offer the S40 user filter by name instead of by id. */
  readonly usersClient?: UserManagementClient;
}

/**
 * Audit screen of S42: the trail of the business, newest first, in Spanish.
 *
 * Only the owner reaches it (S41): the hub does not offer the entry to the other
 * roles and the hand-typed URL shows the no-permission screen, while the API is
 * what actually refuses them.
 *
 * Reading the trail is read-only on purpose (S40): this screen has no action
 * that changes or deletes a record, and it never builds a cursor — it echoes the
 * opaque one the API sent.
 */
export function AuditoriaPage({
  client = DEFAULT_CLIENT,
  usersClient = DEFAULT_USERS_CLIENT,
}: AuditoriaPageProps): JSX.Element {
  const { session, expireSession } = useSession();
  const actor = session?.user ?? null;
  const canView = actor !== null && canViewAudit(actor.role);

  /** What the person typed in the filter form; it only applies on submit. */
  const [form, setForm] = useState<AuditFilterValues>(EMPTY_AUDIT_FILTERS);
  /** The filters the list on screen belongs to. */
  const [applied, setApplied] = useState<AuditFilterValues>(EMPTY_AUDIT_FILTERS);
  const [trailAnswer, setTrailAnswer] = useState<StampedTrail | null>(null);
  const [more, setMore] = useState<StampedMore | null>(null);
  const [users, setUsers] = useState<readonly UserSummary[]>([]);
  const [reloadToken, setReloadToken] = useState(0);

  /**
   * The request the list on screen belongs to. The rows, the loading state and
   * the "Cargar más" state are all derived from it during render, so a new read
   * is never announced by writing state from inside an effect.
   */
  const request: TrailRequest = { applied, reloadToken };
  const trail: TrailState =
    trailAnswer !== null && belongsTo(trailAnswer, request)
      ? trailAnswer.answer
      : { status: 'loading' };
  const loadingMore = more !== null && belongsTo(more, request) && more.state.status === 'loading';
  const moreError =
    more !== null && belongsTo(more, request) && more.state.status === 'error'
      ? more.state.message
      : null;

  /**
   * Id of the newest request of this screen. Every answer is applied only when
   * it belongs to the request the screen is waiting for, so a late page never
   * mixes into a filter the person already left, and a late error never lands
   * on another list (S31).
   */
  const requestRef = useRef(0);

  useEffect(() => {
    if (!canView) {
      return;
    }
    requestRef.current += 1;
    const token = requestRef.current;
    const asked: TrailRequest = { applied, reloadToken };
    void client.listAudit(auditListQuery(applied)).then((result) => {
      if (token !== requestRef.current) {
        return;
      }
      if (!result.ok) {
        if (result.failure.kind === 'http' && result.failure.status === 401) {
          expireSession();
          return;
        }
        setTrailAnswer({
          ...asked,
          answer: { status: 'error', message: managementErrorMessage(result.failure) },
        });
        return;
      }
      setTrailAnswer({
        ...asked,
        answer: {
          status: 'ready',
          entries: result.data.entries,
          nextCursor: result.data.nextCursor,
        },
      });
    });
  }, [applied, canView, client, expireSession, reloadToken]);

  /**
   * The user filter is a list of names; the trail only carries ids, so the
   * screen reads the users the owner may already see. A failure here leaves the
   * filter as `Todos los usuarios` instead of blocking the trail.
   */
  useEffect(() => {
    if (!canView) {
      return;
    }
    let active = true;
    void usersClient.listUsers().then((result) => {
      if (!active) {
        return;
      }
      if (result.ok) {
        setUsers(result.data.users);
        return;
      }
      if (result.failure.kind === 'http' && result.failure.status === 401) {
        expireSession();
      }
    });
    return () => {
      active = false;
    };
  }, [canView, expireSession, usersClient]);

  const retry = (): void => {
    setReloadToken((current) => current + 1);
  };

  const applyFilters = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    setApplied(form);
  };

  const clearFilters = (): void => {
    setForm(EMPTY_AUDIT_FILTERS);
    setApplied(EMPTY_AUDIT_FILTERS);
  };

  const toggleEvent = (option: AuditEvent, checked: boolean): void => {
    setForm((current) => ({
      ...current,
      events: checked
        ? [...current.events, option]
        : current.events.filter((value) => value !== option),
    }));
  };

  /** The next page of the same filter set, with the cursor the API sent. */
  const loadMore = (): void => {
    if (trail.status !== 'ready' || trail.nextCursor === null || loadingMore) {
      return;
    }
    requestRef.current += 1;
    const token = requestRef.current;
    const asked: TrailRequest = { applied, reloadToken };
    const query: AuditListQuery = { ...auditListQuery(applied), cursor: trail.nextCursor };
    setMore({ ...asked, state: { status: 'loading' } });
    void client.listAudit(query).then((result) => {
      if (token !== requestRef.current) {
        return;
      }
      if (!result.ok) {
        if (result.failure.kind === 'http' && result.failure.status === 401) {
          setMore(null);
          expireSession();
          return;
        }
        setMore({
          ...asked,
          state: { status: 'error', message: managementErrorMessage(result.failure) },
        });
        return;
      }
      setMore(null);
      setTrailAnswer((current) =>
        current !== null && belongsTo(current, asked) && current.answer.status === 'ready'
          ? {
              ...current,
              answer: {
                status: 'ready',
                entries: [...current.answer.entries, ...result.data.entries],
                nextCursor: result.data.nextCursor,
              },
            }
          : current,
      );
    });
  };

  if (actor === null || !canView) {
    return <NoPermission />;
  }

  const userOptions: readonly SelectOption[] = [
    { value: '', label: AUDIT_FILTER_LABELS.anyUser },
    ...users.map((user) => ({
      value: user.id,
      label: `${user.fullName} (${user.username})`,
    })),
  ];
  const filtered = auditFiltersActive(applied);

  return (
    <section aria-labelledby="page-title" className="mx-auto max-w-4xl">
      <nav aria-label="Ajustes">
        <Link
          to="/ajustes"
          className="inline-flex min-h-touch items-center text-sm font-medium text-primary underline underline-offset-4"
        >
          ← Ajustes
        </Link>
      </nav>
      <header className="mt-2">
        <h1 id="page-title" className="text-2xl font-semibold tracking-tight">
          Auditoría
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Lo que pasó en la empresa y quién lo hizo, del más reciente al más antiguo. Los registros
          no se pueden editar ni borrar.
        </p>
      </header>

      <form
        aria-label="Filtros de auditoría"
        className="mt-6 space-y-4 rounded-panel border border-border bg-card p-4"
        noValidate
        onSubmit={applyFilters}
      >
        <h2 className="text-sm font-semibold">Filtros</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <FormField
            id="audit-from"
            label={AUDIT_FILTER_LABELS.from}
            type="date"
            value={form.from}
            onChange={(value) => setForm((current) => ({ ...current, from: value }))}
          />
          <FormField
            id="audit-to"
            label={AUDIT_FILTER_LABELS.to}
            type="date"
            value={form.to}
            onChange={(value) => setForm((current) => ({ ...current, to: value }))}
          />
          <SelectField
            id="audit-user"
            label={AUDIT_FILTER_LABELS.user}
            value={form.userId}
            options={userOptions}
            onChange={(value) => setForm((current) => ({ ...current, userId: value }))}
          />
        </div>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{AUDIT_FILTER_LABELS.events}</legend>
          <div className="grid gap-1 sm:grid-cols-2">
            {AUDIT_EVENT_FILTER_OPTIONS.map((option) => (
              <label key={option.value} className="flex min-h-touch items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-5"
                  checked={form.events.includes(option.value)}
                  onChange={(changeEvent) => toggleEvent(option.value, changeEvent.target.checked)}
                />
                <span>{option.label}</span>
              </label>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">{AUDIT_HIDDEN_EVENTS_NOTE}</p>
        </fieldset>

        <div className="flex flex-wrap gap-2">
          <Button type="submit">{AUDIT_FILTER_LABELS.apply}</Button>
          <Button variant="outline" onClick={clearFilters}>
            {AUDIT_FILTER_LABELS.clear}
          </Button>
        </div>
      </form>

      <div className="mt-6">
        {trail.status === 'loading' ? (
          <p className="text-sm text-muted-foreground">{AUDIT_LOADING_MESSAGE}</p>
        ) : null}

        {trail.status === 'error' ? (
          <div
            role="alert"
            className="rounded-control border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger"
          >
            <p>{trail.message}</p>
            <Button variant="outline" size="sm" className="mt-2" onClick={retry}>
              Reintentar
            </Button>
          </div>
        ) : null}

        {trail.status === 'ready' && trail.entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {filtered ? AUDIT_EMPTY_MESSAGE : AUDIT_EMPTY_NO_FILTERS_MESSAGE}
          </p>
        ) : null}

        {trail.status === 'ready' && trail.entries.length > 0 ? (
          <ul className="space-y-3">
            {trail.entries.map((entry, index) => {
              const roleChange = auditEntryRoleChange(entry);
              return (
                <li key={`${entry.event}-${entry.occurredAt}-${index}`}>
                  {/* One card per row: that is the phone layout, which widens
                      into a row from `sm` up (S42). */}
                  <article className="rounded-panel border border-border bg-card p-4 sm:grid sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)] sm:gap-4">
                    <h3 className="text-sm font-semibold">{auditEventLabel(entry.event)}</h3>
                    <dl className="mt-2 grid gap-x-4 gap-y-2 text-sm sm:mt-0 sm:grid-cols-[repeat(auto-fit,minmax(9rem,1fr))]">
                      <div>
                        <dt className="text-xs text-muted-foreground">
                          {AUDIT_FIELD_LABELS.actor}
                        </dt>
                        <dd>{auditEntryActor(entry)}</dd>
                      </div>
                      <div>
                        <dt className="text-xs text-muted-foreground">
                          {AUDIT_FIELD_LABELS.about}
                        </dt>
                        <dd>{auditEntryAbout(entry)}</dd>
                      </div>
                      {roleChange === null ? null : (
                        <div>
                          <dt className="text-xs text-muted-foreground">Cambio de rol</dt>
                          <dd>{roleChange}</dd>
                        </div>
                      )}
                      <div>
                        <dt className="text-xs text-muted-foreground">
                          {AUDIT_FIELD_LABELS.occurredAt}
                        </dt>
                        <dd>
                          <time dateTime={entry.occurredAt}>
                            {formatAuditInstant(entry.occurredAt)}
                          </time>
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-muted-foreground">
                          {AUDIT_FIELD_LABELS.address}
                        </dt>
                        <dd>{entry.address ?? AUDIT_MISSING_VALUE}</dd>
                      </div>
                    </dl>
                  </article>
                </li>
              );
            })}
          </ul>
        ) : null}

        {moreError === null ? null : (
          <div
            role="alert"
            className="mt-4 rounded-control border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger"
          >
            {moreError}
          </div>
        )}

        {trail.status === 'ready' && trail.nextCursor !== null ? (
          <div className="mt-4">
            <Button variant="outline" disabled={loadingMore} onClick={loadMore}>
              {AUDIT_LOAD_MORE_LABEL}
            </Button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
