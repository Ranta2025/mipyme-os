import type { BranchSummary } from '@mipyme-os/contracts';
import { useEffect, useRef, useState, type FormEvent, type JSX } from 'react';
import { Link } from 'react-router';
import type { ApiFailure, ApiResult } from '../../../shared/api/api-result';
import { createBranchClient, type BranchClient } from '../../../shared/api/identity-client';
import { useSession } from '../../../shared/session/session-provider';
import { Button } from '../../../shared/ui/button';
import {
  BRANCHES_EMPTY_MESSAGE,
  BRANCH_CHANGE_UNKNOWN_MESSAGE,
  BRANCHES_LOADING_MESSAGE,
  BRANCH_ACTIVE_LABEL,
  BRANCH_INACTIVE_LABEL,
  BRANCH_MAIN_LABEL,
  BRANCH_MAIN_NOTE,
  BRANCH_NO_ADDRESS_LABEL,
  BRANCH_NO_PHONE_LABEL,
} from '../lib/copy';
import {
  branchFieldErrors,
  failureMessage,
  isUnknownChangeOutcome,
  managementErrorMessage,
} from '../lib/errors';
import { branchActionPermissions, canManageBranches, canViewBranchList } from '../lib/permissions';
import { optionalText, validateBranch, type BranchValues } from '../lib/validation';
import { FormField } from '../ui/form-field';
import { NoPermission } from '../ui/no-permission';

const DEFAULT_CLIENT = createBranchClient();

type ListState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly branches: readonly BranchSummary[] };

type Panel =
  { readonly kind: 'create' } | { readonly kind: 'edit'; readonly branch: BranchSummary };

const EMPTY_VALUES: BranchValues = { name: '', address: '', phone: '' };

function upsert(branches: readonly BranchSummary[], next: BranchSummary): readonly BranchSummary[] {
  return branches.some((branch) => branch.id === next.id)
    ? branches.map((branch) => (branch.id === next.id ? next : branch))
    : [...branches, next];
}

function panelTitle(panel: Panel): string {
  return panel.kind === 'create' ? 'Nueva sucursal' : 'Editar sucursal';
}

function submitLabel(panel: Panel): string {
  return panel.kind === 'create' ? 'Crear sucursal' : 'Guardar cambios';
}

/** The form as the request bodies of S35: whole, and a blank contact is `null`. */
function valuesToBody(values: BranchValues): {
  readonly name: string;
  readonly address: string | null;
  readonly phone: string | null;
} {
  return {
    name: values.name.trim(),
    address: optionalText(values.address),
    phone: optionalText(values.phone),
  };
}

export interface SucursalesPageProps {
  /** Injectable transport; the app talks to the branch endpoints. */
  readonly client?: BranchClient;
}

/**
 * Branches screen of S39: the business keeps one main branch, which is listed
 * with the rest and cannot be deactivated; a deactivated branch stays in the
 * list and comes back with its reactivate action.
 *
 * Only the roles of the S39 capability reach it: the hub does not offer the
 * entry to the others, and the URL by hand shows the no-permission screen. The
 * API is what enforces it; this screen only reflects the same table.
 */
export function SucursalesPage({ client = DEFAULT_CLIENT }: SucursalesPageProps): JSX.Element {
  const { session, expireSession } = useSession();
  const actor = session?.user ?? null;
  const canView = actor !== null && canViewBranchList(actor.role);
  const canManage = actor !== null && canManageBranches(actor.role);

  const [list, setList] = useState<ListState>({ status: 'loading' });
  const [panel, setPanel] = useState<Panel | null>(null);
  const [values, setValues] = useState<BranchValues>(EMPTY_VALUES);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<string, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  /** Monotonic id of every change this screen starts. */
  const nextChangeIdRef = useRef(0);
  /**
   * Id of the change in flight. Only the answer that matches it is applied, so
   * a late one never acts on a panel opened afterwards (S31).
   */
  const activeChangeRef = useRef<number | null>(null);
  /** The panel open right now, compared by identity with the one that sent a request. */
  const openPanelRef = useRef<Panel | null>(null);

  useEffect(() => {
    openPanelRef.current = panel;
  }, [panel]);

  /** Bumped by the retry button; the effect owns the request lifecycle. */
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    if (!canView) {
      return;
    }
    let active = true;
    void client.listBranches().then((result) => {
      if (!active) {
        return;
      }
      if (!result.ok) {
        if (result.failure.kind === 'http' && result.failure.status === 401) {
          expireSession();
          return;
        }
        setList({ status: 'error', message: managementErrorMessage(result.failure) });
        return;
      }
      setList({ status: 'ready', branches: result.data.branches });
    });
    return () => {
      active = false;
    };
  }, [client, canView, expireSession, reloadToken]);

  const retry = (): void => {
    setList({ status: 'loading' });
    setReloadToken((current) => current + 1);
  };

  /**
   * Starts one change: the screen now waits for this answer alone, and the
   * notices of the previous action go away (S31).
   */
  const beginChange = (): number => {
    nextChangeIdRef.current += 1;
    activeChangeRef.current = nextChangeIdRef.current;
    setPending(true);
    setNotice(null);
    setActionError(null);
    setFormError(null);
    setFieldErrors({});
    return nextChangeIdRef.current;
  };

  /** `true` only for the answer of the change the screen is waiting for. */
  const finishChange = (id: number): boolean => {
    if (activeChangeRef.current !== id) {
      return false;
    }
    activeChangeRef.current = null;
    setPending(false);
    return true;
  };

  /** `true` while the panel that sent the request is the one still on screen. */
  const isPanelOpen = (sentFrom: Panel): boolean => openPanelRef.current === sentFrom;

  const closeSendingPanel = (sentFrom: Panel): void => {
    if (isPanelOpen(sentFrom)) {
      setPanel(null);
    }
  };

  /** `true` when the answer was a 401, which ends the session instead of a message. */
  const endsTheSession = (failure: ApiFailure): boolean => {
    if (failure.kind === 'http' && failure.status === 401) {
      expireSession();
      return true;
    }
    return false;
  };

  /** Failure of a row action, which owns no panel of its own. */
  const failAtPage = (failure: ApiFailure): void => {
    if (endsTheSession(failure)) {
      return;
    }
    if (isUnknownChangeOutcome(failure)) {
      // S32: the branch may already hold the new state; say how to check it.
      setActionError(BRANCH_CHANGE_UNKNOWN_MESSAGE);
      return;
    }
    setActionError(failureMessage(failure));
  };

  /**
   * Failure of the form: next to its field while its panel is open. A message
   * that belongs to a panel the person already left never marks another
   * panel; it goes to the page instead (S8, S31).
   */
  const failAtPanel = (sentFrom: Panel, failure: ApiFailure): void => {
    if (endsTheSession(failure)) {
      return;
    }
    if (isUnknownChangeOutcome(failure)) {
      // S32: no readable answer, so the branch may already be saved.
      if (isPanelOpen(sentFrom)) {
        setFormError(BRANCH_CHANGE_UNKNOWN_MESSAGE);
      } else {
        setActionError(BRANCH_CHANGE_UNKNOWN_MESSAGE);
      }
      return;
    }
    if (!isPanelOpen(sentFrom)) {
      setActionError(failureMessage(failure));
      return;
    }
    const split = branchFieldErrors(failure);
    setFieldErrors(split.fields);
    // A message already shown next to its field is not repeated above the form.
    setFormError(Object.keys(split.fields).length > 0 ? null : managementErrorMessage(failure));
  };

  const applyBranch = (branch: BranchSummary): void => {
    setList((current) =>
      current.status === 'ready'
        ? { status: 'ready', branches: upsert(current.branches, branch) }
        : current,
    );
  };

  const runFormAction = (
    call: Promise<ApiResult<{ readonly branch: BranchSummary }>>,
    sentFrom: Panel,
    successNotice: string,
  ): void => {
    const id = beginChange();
    void call.then((result) => {
      if (!finishChange(id)) {
        return;
      }
      if (!result.ok) {
        failAtPanel(sentFrom, result.failure);
        return;
      }
      applyBranch(result.data.branch);
      closeSendingPanel(sentFrom);
      setNotice(successNotice);
    });
  };

  const runRowAction = (
    call: Promise<ApiResult<{ readonly branch: BranchSummary }>>,
    successNotice: string,
  ): void => {
    const id = beginChange();
    void call.then((result) => {
      if (!finishChange(id)) {
        return;
      }
      if (!result.ok) {
        failAtPage(result.failure);
        return;
      }
      applyBranch(result.data.branch);
      setNotice(successNotice);
    });
  };

  const openCreate = (): void => {
    setPanel({ kind: 'create' });
    setValues(EMPTY_VALUES);
    setFieldErrors({});
    setFormError(null);
    setActionError(null);
    setNotice(null);
  };

  const openEdit = (branch: BranchSummary): void => {
    setPanel({ kind: 'edit', branch });
    setValues({ name: branch.name, address: branch.address ?? '', phone: branch.phone ?? '' });
    setFieldErrors({});
    setFormError(null);
    setActionError(null);
    setNotice(null);
  };

  const closePanel = (): void => {
    setPanel(null);
    setFieldErrors({});
    setFormError(null);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (panel === null) {
      return;
    }
    setFormError(null);
    setFieldErrors({});

    const errors = validateBranch(values);
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }
    const body = valuesToBody(values);
    if (panel.kind === 'create') {
      runFormAction(client.createBranch(body), panel, 'Sucursal creada.');
      return;
    }
    runFormAction(client.updateBranch(panel.branch.id, body), panel, 'Sucursal actualizada.');
  };

  if (actor === null || !canView) {
    return <NoPermission />;
  }

  return (
    <section aria-labelledby="page-title" className="mx-auto max-w-3xl">
      <nav aria-label="Ajustes">
        <Link
          to="/ajustes"
          className="inline-flex min-h-touch items-center text-sm font-medium text-primary underline underline-offset-4"
        >
          ← Ajustes
        </Link>
      </nav>
      <header className="mt-2 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 id="page-title" className="text-2xl font-semibold tracking-tight">
            Sucursales
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Los locales de la empresa. Una sucursal desactivada sigue en la lista y se puede
            reactivar; nunca se borra.
          </p>
        </div>
        {canManage ? <Button onClick={openCreate}>Nueva sucursal</Button> : null}
      </header>

      {notice === null ? null : (
        <p
          role="status"
          className="mt-4 rounded-control border border-border bg-muted px-3 py-2 text-sm"
        >
          {notice}
        </p>
      )}

      {actionError === null ? null : (
        <div
          role="alert"
          className="mt-4 rounded-control border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger"
        >
          {actionError}
        </div>
      )}

      <div className="mt-6">
        {list.status === 'loading' ? (
          <p className="text-sm text-muted-foreground">{BRANCHES_LOADING_MESSAGE}</p>
        ) : null}

        {list.status === 'error' ? (
          <div
            role="alert"
            className="rounded-control border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger"
          >
            <p>{list.message}</p>
            <Button variant="outline" size="sm" className="mt-2" onClick={retry}>
              Reintentar
            </Button>
          </div>
        ) : null}

        {list.status === 'ready' && list.branches.length === 0 ? (
          <p className="text-sm text-muted-foreground">{BRANCHES_EMPTY_MESSAGE}</p>
        ) : null}

        {list.status === 'ready' && list.branches.length > 0 ? (
          <ul className="space-y-3">
            {list.branches.map((branch) => {
              const actions = branchActionPermissions(branch);
              return (
                <li key={branch.id} className="rounded-panel border border-border bg-card p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                        <span>{branch.name}</span>
                        {branch.isMain ? (
                          <span className="inline-flex items-center rounded-control bg-muted px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                            {BRANCH_MAIN_LABEL}
                          </span>
                        ) : null}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        <span>{branch.isActive ? BRANCH_ACTIVE_LABEL : BRANCH_INACTIVE_LABEL}</span>
                        {' · '}
                        <span>{branch.address ?? BRANCH_NO_ADDRESS_LABEL}</span>
                        {' · '}
                        <span>{branch.phone ?? BRANCH_NO_PHONE_LABEL}</span>
                      </p>
                      {branch.isMain ? (
                        <p className="mt-1 text-xs text-muted-foreground">{BRANCH_MAIN_NOTE}</p>
                      ) : null}
                    </div>
                    {canManage ? (
                      <div className="flex flex-wrap gap-2">
                        {actions.edit ? (
                          <Button variant="outline" size="sm" onClick={() => openEdit(branch)}>
                            Editar
                          </Button>
                        ) : null}
                        {actions.deactivate ? (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={pending}
                            onClick={() => {
                              runRowAction(
                                client.deactivateBranch(branch.id),
                                'Sucursal desactivada.',
                              );
                            }}
                          >
                            Desactivar
                          </Button>
                        ) : null}
                        {actions.reactivate ? (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={pending}
                            onClick={() => {
                              runRowAction(
                                client.reactivateBranch(branch.id),
                                'Sucursal reactivada.',
                              );
                            }}
                          >
                            Reactivar
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>

      {panel === null ? null : (
        <form
          className="mt-6 space-y-4 rounded-panel border border-border bg-card p-4"
          noValidate
          onSubmit={handleSubmit}
        >
          <h2 className="text-lg font-semibold">{panelTitle(panel)}</h2>

          <FormField
            id="branch-name"
            label="Nombre"
            value={values.name}
            error={fieldErrors['name']}
            disabled={pending}
            onChange={(value) => setValues((current) => ({ ...current, name: value }))}
          />
          <FormField
            id="branch-address"
            label="Dirección"
            value={values.address}
            error={fieldErrors['address']}
            disabled={pending}
            onChange={(value) => setValues((current) => ({ ...current, address: value }))}
          />
          <FormField
            id="branch-phone"
            label="Teléfono"
            value={values.phone}
            error={fieldErrors['phone']}
            disabled={pending}
            onChange={(value) => setValues((current) => ({ ...current, phone: value }))}
          />

          {formError === null ? null : (
            <div
              role="alert"
              className="rounded-control border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger"
            >
              {formError}
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={pending}>
              {submitLabel(panel)}
            </Button>
            <Button variant="outline" disabled={pending} onClick={closePanel}>
              Cancelar
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
