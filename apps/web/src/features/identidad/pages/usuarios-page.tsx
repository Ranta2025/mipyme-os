import {
  type ApiFailure,
  type ApiResult,
} from '../../../shared/api/api-result';
import {
  createUserManagementClient,
  type UserManagementClient,
} from '../../../shared/api/identity-client';
import { useSession } from '../../../shared/session/session-provider';
import { Button } from '../../../shared/ui/button';
import type { UserSummary } from '@mipyme-os/contracts';
import { useEffect, useState, type FormEvent, type JSX } from 'react';
import { Link } from 'react-router';
import {
  ROLE_LABELS,
  USER_ACTIVE_LABEL,
  USER_INACTIVE_LABEL,
  USERS_EMPTY_MESSAGE,
  USERS_LOADING_MESSAGE,
} from '../lib/copy';
import { managementErrorMessage, managementFieldErrors } from '../lib/errors';
import {
  assignableRoles,
  canCreateUser,
  canViewUserList,
  keepsOwnRole,
  userActionPermissions,
} from '../lib/permissions';
import {
  isAssignableRole,
  validateCreateUser,
  validateEditUser,
  validateResetPassword,
  type CreateUserValues,
  type EditUserValues,
} from '../lib/validation';
import { FormField } from '../ui/form-field';
import { NoPermission } from '../ui/no-permission';
import { SelectField } from '../ui/select-field';

const DEFAULT_CLIENT = createUserManagementClient();

type ListState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly users: readonly UserSummary[] };

type Panel =
  | { readonly kind: 'create' }
  | { readonly kind: 'edit'; readonly user: UserSummary }
  | { readonly kind: 'reset'; readonly user: UserSummary };

const EMPTY_VALUES: CreateUserValues = { fullName: '', username: '', role: '', password: '' };

function sortUsers(users: readonly UserSummary[]): readonly UserSummary[] {
  return [...users].sort((left, right) => left.fullName.localeCompare(right.fullName, 'es'));
}

function upsert(users: readonly UserSummary[], next: UserSummary): readonly UserSummary[] {
  return users.some((user) => user.id === next.id)
    ? users.map((user) => (user.id === next.id ? next : user))
    : [...users, next];
}

function panelTitle(panel: Panel): string {
  switch (panel.kind) {
    case 'create':
      return 'Nuevo usuario';
    case 'edit':
      return 'Editar usuario';
    case 'reset':
      return 'Restablecer contraseña';
  }
}

function submitLabel(panel: Panel): string {
  switch (panel.kind) {
    case 'create':
      return 'Crear usuario';
    case 'edit':
      return 'Guardar cambios';
    case 'reset':
      return 'Guardar contraseña';
  }
}

export interface UsuariosPageProps {
  /** Injectable transport; the app talks to the user-management endpoints. */
  readonly client?: UserManagementClient;
}

/**
 * User management of S10-S11 (S17): the list of S20, and only the manager
 * actions the signed-in role is allowed. The screen reads the permission table
 * of the contracts, so a denied action is not shown at all, and opening the
 * screen without the capability shows the no-permission page.
 */
export function UsuariosPage({ client = DEFAULT_CLIENT }: UsuariosPageProps): JSX.Element {
  const { session, expireSession } = useSession();
  const actor = session?.user ?? null;
  const canView = actor !== null && canViewUserList(actor.role);
  const roles = actor === null ? [] : assignableRoles(actor.role);
  const showCreate = actor !== null && canCreateUser(actor.role);

  const [list, setList] = useState<ListState>({ status: 'loading' });
  const [panel, setPanel] = useState<Panel | null>(null);
  const [values, setValues] = useState<CreateUserValues>(EMPTY_VALUES);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<string, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  /** Bumped by the retry button; the effect owns the request lifecycle. */
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    if (!canView) {
      return;
    }
    let active = true;
    void client.listUsers().then((result) => {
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
      setList({ status: 'ready', users: sortUsers(result.data.users) });
    });
    return () => {
      active = false;
    };
  }, [client, canView, expireSession, reloadToken]);

  const retry = (): void => {
    setList({ status: 'loading' });
    setReloadToken((current) => current + 1);
  };

  const fail = (failure: ApiFailure, target: 'form' | 'page'): void => {
    if (failure.kind === 'http' && failure.status === 401) {
      expireSession();
      return;
    }
    const split = managementFieldErrors(failure);
    if (target === 'page') {
      setActionError(managementErrorMessage(failure));
      return;
    }
    setFieldErrors(split.fields);
    // A message already shown next to its field is not repeated above the form.
    setFormError(Object.keys(split.fields).length > 0 ? null : managementErrorMessage(failure));
  };

  const runUserAction = (call: Promise<ApiResult<{ readonly user: UserSummary }>>): void => {
    setPending(true);
    setActionError(null);
    setFormError(null);
    setFieldErrors({});
    void call.then((result) => {
      setPending(false);
      if (!result.ok) {
        fail(result.failure, 'form');
        return;
      }
      setList((current) =>
        current.status === 'ready'
          ? { status: 'ready', users: sortUsers(upsert(current.users, result.data.user)) }
          : current,
      );
      setPanel(null);
      setNotice(
        panel?.kind === 'create'
          ? 'Usuario creado.'
          : panel?.kind === 'reset'
            ? 'Contraseña restablecida.'
            : 'Usuario actualizado.',
      );
    });
  };

  const runResetPassword = (
    call: Promise<ApiResult<{ readonly passwordChanged: true }>>,
  ): void => {
    setPending(true);
    setActionError(null);
    setFormError(null);
    setFieldErrors({});
    void call.then((result) => {
      setPending(false);
      if (!result.ok) {
        fail(result.failure, 'form');
        return;
      }
      setPanel(null);
      setNotice('Contraseña restablecida.');
    });
  };

  const openCreate = (): void => {
    setPanel({ kind: 'create' });
    setValues({ ...EMPTY_VALUES, role: roles[0] ?? '' });
    setFieldErrors({});
    setFormError(null);
    setActionError(null);
    setNotice(null);
  };

  const openEdit = (user: UserSummary): void => {
    setPanel({ kind: 'edit', user });
    setValues({ fullName: user.fullName, username: user.username, role: user.role, password: '' });
    setFieldErrors({});
    setFormError(null);
    setActionError(null);
    setNotice(null);
  };

  const openReset = (user: UserSummary): void => {
    setPanel({ kind: 'reset', user });
    setValues(EMPTY_VALUES);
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

    if (panel.kind === 'create') {
      const errors = validateCreateUser(values, roles);
      if (Object.keys(errors).length > 0) {
        setFieldErrors(errors);
        return;
      }
      if (!isAssignableRole(values.role, roles)) {
        return;
      }
      runUserAction(
        client.createUser({
          fullName: values.fullName.trim(),
          username: values.username.trim(),
          role: values.role,
          password: values.password,
        }),
      );
      return;
    }

    if (panel.kind === 'edit') {
      const editValues: EditUserValues = { fullName: values.fullName, role: values.role };
      const errors = validateEditUser(editValues, roles, panel.user.role);
      if (Object.keys(errors).length > 0) {
        setFieldErrors(errors);
        return;
      }
      // The role is sent unchanged on the actor's own row (S11); any other role
      // must be one this actor may assign.
      if (values.role !== panel.user.role && !isAssignableRole(values.role, roles)) {
        return;
      }
      runUserAction(
        client.updateUser(panel.user.id, {
          fullName: values.fullName.trim(),
          role: values.role,
        }),
      );
      return;
    }

    const passwordError = validateResetPassword(values.password);
    if (passwordError !== undefined) {
      setFieldErrors({ password: passwordError });
      return;
    }
    runResetPassword(client.resetUserPassword(panel.user.id, { password: values.password }));
  };

  if (actor === null || !canView) {
    return <NoPermission />;
  }

  const roleOptions = roles.map((role) => ({ value: role, label: ROLE_LABELS[role] }));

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
            Usuarios
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Las personas que pueden entrar al panel. Los usuarios nunca se borran: se desactivan.
          </p>
        </div>
        {showCreate ? <Button onClick={openCreate}>Nuevo usuario</Button> : null}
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
          <p className="text-sm text-muted-foreground">{USERS_LOADING_MESSAGE}</p>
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

        {list.status === 'ready' && list.users.length === 0 ? (
          <p className="text-sm text-muted-foreground">{USERS_EMPTY_MESSAGE}</p>
        ) : null}

        {list.status === 'ready' && list.users.length > 0 ? (
          <ul className="space-y-3">
            {list.users.map((user) => {
              const actions = userActionPermissions(actor, user);
              return (
                <li key={user.id} className="rounded-panel border border-border bg-card p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold">{user.fullName}</p>
                      <p className="text-xs text-muted-foreground">
                        <span>{user.username}</span>
                        {' · '}
                        <span>{ROLE_LABELS[user.role]}</span>
                        {' · '}
                        <span>{user.isActive ? USER_ACTIVE_LABEL : USER_INACTIVE_LABEL}</span>
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {actions.edit ? (
                        <Button variant="outline" size="sm" onClick={() => openEdit(user)}>
                          Editar
                        </Button>
                      ) : null}
                      {actions.deactivate ? (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={pending}
                          onClick={() => {
                            setPending(true);
                            setActionError(null);
                            void client.deactivateUser(user.id).then((result) => {
                              setPending(false);
                              if (!result.ok) {
                                fail(result.failure, 'page');
                                return;
                              }
                              setList((current) =>
                                current.status === 'ready'
                                  ? {
                                      status: 'ready',
                                      users: sortUsers(upsert(current.users, result.data.user)),
                                    }
                                  : current,
                              );
                              setNotice('Usuario desactivado.');
                            });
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
                            setPending(true);
                            setActionError(null);
                            void client.reactivateUser(user.id).then((result) => {
                              setPending(false);
                              if (!result.ok) {
                                fail(result.failure, 'page');
                                return;
                              }
                              setList((current) =>
                                current.status === 'ready'
                                  ? {
                                      status: 'ready',
                                      users: sortUsers(upsert(current.users, result.data.user)),
                                    }
                                  : current,
                              );
                              setNotice('Usuario reactivado.');
                            });
                          }}
                        >
                          Reactivar
                        </Button>
                      ) : null}
                      {actions.resetPassword ? (
                        <Button variant="outline" size="sm" onClick={() => openReset(user)}>
                          Restablecer contraseña
                        </Button>
                      ) : null}
                    </div>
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

          {panel.kind === 'reset' ? null : (
            <>
              <FormField
                id="user-full-name"
                label="Nombre completo"
                value={values.fullName}
                autoComplete="name"
                error={fieldErrors['fullName']}
                disabled={pending}
                onChange={(value) => setValues((current) => ({ ...current, fullName: value }))}
              />
              {panel.kind === 'create' ? (
                <FormField
                  id="user-username"
                  label="Nombre de usuario"
                  value={values.username}
                  autoComplete="username"
                  error={fieldErrors['username']}
                  disabled={pending}
                  onChange={(value) => setValues((current) => ({ ...current, username: value }))}
                />
              ) : (
                <p className="text-sm text-muted-foreground">
                  Usuario <span className="font-medium">{panel.user.username}</span>. El nombre de
                  usuario no se puede cambiar.
                </p>
              )}
              {panel.kind === 'edit' && keepsOwnRole(actor, panel.user) ? (
                <p className="text-sm text-muted-foreground">
                  Tu rol <span className="font-medium">{ROLE_LABELS[panel.user.role]}</span> no se
                  puede cambiar.
                </p>
              ) : (
                <SelectField
                  id="user-role"
                  label="Rol"
                  value={values.role}
                  options={roleOptions}
                  error={fieldErrors['role']}
                  disabled={pending}
                  onChange={(value) => setValues((current) => ({ ...current, role: value }))}
                />
              )}
            </>
          )}

          {panel.kind === 'create' ? (
            <FormField
              id="user-password"
              label="Contraseña"
              type="password"
              value={values.password}
              autoComplete="new-password"
              error={fieldErrors['password']}
              disabled={pending}
              onChange={(value) => setValues((current) => ({ ...current, password: value }))}
            />
          ) : null}

          {panel.kind === 'reset' ? (
            <FormField
              id="user-new-password"
              label="Nueva contraseña"
              type="password"
              value={values.password}
              autoComplete="new-password"
              error={fieldErrors['password']}
              disabled={pending}
              onChange={(value) => setValues((current) => ({ ...current, password: value }))}
            />
          ) : null}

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
