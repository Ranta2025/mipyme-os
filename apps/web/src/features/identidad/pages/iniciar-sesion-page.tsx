import type { FormEvent, JSX } from 'react';
import { useState } from 'react';
import { useSession } from '../../../shared/session/session-provider';
import { Button } from '../../../shared/ui/button';
import { loginErrorMessage } from '../lib/errors';
import { validateLogin, type FieldErrors, type LoginValues } from '../lib/validation';
import { AuthLayout } from '../ui/auth-layout';
import { FormField } from '../ui/form-field';

const EMPTY_VALUES: LoginValues = { username: '', password: '' };

/**
 * Login screen (S3): username and password, no email. A wrong user, a wrong
 * password and an inactive user land on the same message, and an unreachable
 * API says so instead of blaming the credentials.
 */
export function IniciarSesionPage(): JSX.Element {
  const { login, notice } = useSession();
  const [values, setValues] = useState<LoginValues>(EMPTY_VALUES);
  const [errors, setErrors] = useState<FieldErrors<LoginValues>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const update = (field: keyof LoginValues) => (value: string) => {
    setValues((current) => ({ ...current, [field]: value }));
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const nextErrors = validateLogin(values);
    setErrors(nextErrors);
    setFormError(null);
    if (Object.keys(nextErrors).length > 0) {
      return;
    }

    setPending(true);
    void login({ username: values.username.trim(), password: values.password }).then((result) => {
      if (!result.ok) {
        setPending(false);
        setFormError(loginErrorMessage(result.failure));
      }
    });
  };

  return (
    <AuthLayout
      title="Iniciar sesión"
      description="Entra con tu nombre de usuario y tu contraseña. Si no los tienes, pídeselos al propietario de la empresa."
    >
      <form className="space-y-4" noValidate onSubmit={handleSubmit}>
        {notice === null ? null : (
          <p
            role="status"
            className="rounded-control border border-border bg-muted px-3 py-2 text-sm"
          >
            {notice}
          </p>
        )}

        <FormField
          id="login-username"
          label="Nombre de usuario"
          value={values.username}
          autoComplete="username"
          error={errors.username}
          disabled={pending}
          onChange={update('username')}
        />
        <FormField
          id="login-password"
          label="Contraseña"
          type="password"
          value={values.password}
          autoComplete="current-password"
          error={errors.password}
          disabled={pending}
          onChange={update('password')}
        />

        {formError === null ? null : (
          <div
            role="alert"
            className="rounded-control border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger"
          >
            {formError}
          </div>
        )}

        <Button type="submit" className="w-full" disabled={pending}>
          {pending ? 'Entrando…' : 'Entrar'}
        </Button>
      </form>
    </AuthLayout>
  );
}
