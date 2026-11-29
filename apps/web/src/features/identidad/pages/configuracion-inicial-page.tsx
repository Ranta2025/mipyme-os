import type { FormEvent, JSX } from 'react';
import { useState } from 'react';
import { useSession } from '../../../shared/session/session-provider';
import { Button } from '../../../shared/ui/button';
import { setupErrorMessage, splitServerFieldErrors } from '../lib/errors';
import { validateSetup, type FieldErrors, type SetupValues } from '../lib/validation';
import { AuthLayout } from '../ui/auth-layout';
import { FormField } from '../ui/form-field';

const EMPTY_VALUES: SetupValues = {
  businessName: '',
  ownerFullName: '',
  username: '',
  password: '',
};

interface FormFailure {
  readonly message: string;
  readonly details: readonly string[];
}

/**
 * First-run screen (S2): the business and its owner in one request, and the
 * owner comes out signed in. Once a business exists the API refuses the call
 * and the session provider moves to the login screen with the contract message.
 */
export function ConfiguracionInicialPage(): JSX.Element {
  const { setup } = useSession();
  const [values, setValues] = useState<SetupValues>(EMPTY_VALUES);
  const [errors, setErrors] = useState<FieldErrors<SetupValues>>({});
  const [formError, setFormError] = useState<FormFailure | null>(null);
  const [pending, setPending] = useState(false);

  const update = (field: keyof SetupValues) => (value: string) => {
    setValues((current) => ({ ...current, [field]: value }));
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const nextErrors = validateSetup(values);
    setErrors(nextErrors);
    setFormError(null);
    if (Object.keys(nextErrors).length > 0) {
      return;
    }

    setPending(true);
    void setup({
      businessName: values.businessName.trim(),
      ownerFullName: values.ownerFullName.trim(),
      username: values.username.trim(),
      password: values.password,
    }).then((result) => {
      if (result.ok) {
        return;
      }
      setPending(false);
      // A message the server paired with a field is shown under that input; only
      // the leftovers stay in the form-level list (S8).
      const server = splitServerFieldErrors(result.failure);
      setErrors(server.fields);
      setFormError({
        message: setupErrorMessage(result.failure),
        details: server.others,
      });
    });
  };

  return (
    <AuthLayout
      title="Configuración inicial"
      description="Todavía no hay ninguna empresa en esta instalación. Escribe sus datos y los del propietario: la empresa se crea y quedas con la sesión iniciada."
    >
      <form className="space-y-4" noValidate onSubmit={handleSubmit}>
        <FormField
          id="setup-business-name"
          label="Nombre de la empresa"
          value={values.businessName}
          autoComplete="organization"
          error={errors.businessName}
          disabled={pending}
          onChange={update('businessName')}
        />
        <FormField
          id="setup-owner-full-name"
          label="Nombre completo del propietario"
          value={values.ownerFullName}
          autoComplete="name"
          error={errors.ownerFullName}
          disabled={pending}
          onChange={update('ownerFullName')}
        />
        <FormField
          id="setup-username"
          label="Nombre de usuario"
          value={values.username}
          autoComplete="username"
          error={errors.username}
          disabled={pending}
          onChange={update('username')}
        />
        <FormField
          id="setup-password"
          label="Contraseña"
          type="password"
          value={values.password}
          autoComplete="new-password"
          error={errors.password}
          disabled={pending}
          onChange={update('password')}
        />

        {formError === null ? null : (
          <div
            role="alert"
            className="rounded-control border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger"
          >
            <p>{formError.message}</p>
            {formError.details.length === 0 ? null : (
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {formError.details.map((detail) => (
                  <li key={detail}>{detail}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        <Button type="submit" className="w-full" disabled={pending}>
          {pending ? 'Creando la empresa…' : 'Configurar empresa'}
        </Button>
      </form>
    </AuthLayout>
  );
}
