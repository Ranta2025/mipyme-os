import { useState, type FormEvent, type JSX } from 'react';
import { Link } from 'react-router';
import type { ApiFailure } from '../../../shared/api/api-result';
import {
  createUserManagementClient,
  type UserManagementClient,
} from '../../../shared/api/identity-client';
import { useSession } from '../../../shared/session/session-provider';
import { Button } from '../../../shared/ui/button';
import { PASSWORD_CHANGE_UNKNOWN_MESSAGE } from '../lib/copy';
import {
  isUnknownPasswordChangeOutcome,
  managementErrorMessage,
  managementFieldErrors,
} from '../lib/errors';
import { validateOwnPassword, type OwnPasswordValues } from '../lib/validation';
import { FormField } from '../ui/form-field';

const DEFAULT_CLIENT = createUserManagementClient();

export interface CambiarContrasenaPageProps {
  /** Injectable transport; the app talks to the own-password endpoint. */
  readonly client?: UserManagementClient;
}

/**
 * Own password of every role (S14, S17): the current password proves who is
 * asking, a wrong one changes nothing and is throttled like a failed login, and
 * the change keeps this session while revoking the others (S13).
 */
export function CambiarContrasenaPage({
  client = DEFAULT_CLIENT,
}: CambiarContrasenaPageProps): JSX.Element {
  const { expireSession } = useSession();
  const [values, setValues] = useState<OwnPasswordValues>({
    currentPassword: '',
    newPassword: '',
  });
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<string, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const fail = (failure: ApiFailure): void => {
    if (failure.kind === 'http' && failure.status === 401) {
      expireSession();
      return;
    }
    if (isUnknownPasswordChangeOutcome(failure)) {
      // S32: without a readable answer the change may already have happened, so
      // the screen never calls it a plain failure and invites a check first.
      setFieldErrors({});
      setFormError(PASSWORD_CHANGE_UNKNOWN_MESSAGE);
      return;
    }
    const split = managementFieldErrors(failure);
    setFieldErrors(split.fields);
    // A wrong current password already appears under its field; never twice.
    setFormError(Object.keys(split.fields).length > 0 ? null : managementErrorMessage(failure));
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    setFormError(null);
    setNotice(null);
    const errors = validateOwnPassword(values);
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    setPending(true);
    void client
      .changeOwnPassword({
        currentPassword: values.currentPassword,
        newPassword: values.newPassword,
      })
      .then((result) => {
        setPending(false);
        if (!result.ok) {
          fail(result.failure);
          return;
        }
        setFieldErrors({});
        setValues({ currentPassword: '', newPassword: '' });
        setNotice('Tu contraseña se cambió. Esta sesión sigue abierta y las demás se cerraron.');
      });
  };

  return (
    <section aria-labelledby="page-title" className="mx-auto max-w-2xl">
      <nav aria-label="Ajustes">
        <Link
          to="/ajustes"
          className="inline-flex min-h-touch items-center text-sm font-medium text-primary underline underline-offset-4"
        >
          ← Ajustes
        </Link>
      </nav>
      <h1 id="page-title" className="mt-2 text-2xl font-semibold tracking-tight">
        Cambiar contraseña
      </h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Escribe tu contraseña actual y la nueva. Al guardarla, las demás sesiones de tu usuario se
        cierran.
      </p>

      <form
        className="mt-6 space-y-4 rounded-panel border border-border bg-card p-4"
        noValidate
        onSubmit={handleSubmit}
      >
        <FormField
          id="own-current-password"
          label="Contraseña actual"
          type="password"
          value={values.currentPassword}
          autoComplete="current-password"
          error={fieldErrors['currentPassword']}
          disabled={pending}
          onChange={(value) => setValues((current) => ({ ...current, currentPassword: value }))}
        />
        <FormField
          id="own-new-password"
          label="Nueva contraseña"
          type="password"
          value={values.newPassword}
          autoComplete="new-password"
          error={fieldErrors['newPassword']}
          disabled={pending}
          onChange={(value) => setValues((current) => ({ ...current, newPassword: value }))}
        />

        {formError === null ? null : (
          <div
            role="alert"
            className="rounded-control border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger"
          >
            {formError}
          </div>
        )}

        {notice === null ? null : (
          <p
            role="status"
            className="rounded-control border border-border bg-muted px-3 py-2 text-sm"
          >
            {notice}
          </p>
        )}

        <Button type="submit" className="w-full" disabled={pending}>
          {pending ? 'Guardando…' : 'Cambiar contraseña'}
        </Button>
      </form>
    </section>
  );
}
