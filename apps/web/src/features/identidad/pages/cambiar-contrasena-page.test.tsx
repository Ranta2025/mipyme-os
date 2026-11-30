import {
  IDENTITY_ERROR_CODES,
  IDENTITY_ERROR_MESSAGES,
  IDENTITY_VALIDATION_MESSAGES,
} from '@mipyme-os/contracts';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { UserManagementClient } from '../../../shared/api/identity-client';
import { SessionProvider } from '../../../shared/session/session-provider';
import {
  SIGNED_IN_STATE,
  httpFailure,
  unexpectedFailure,
  unreachableFailure,
} from '../../../test/identity-fixtures';
import { THROTTLED_MESSAGE, PASSWORD_CHANGE_UNKNOWN_MESSAGE } from '../lib/copy';
import { RequireSession } from '../routing/require-session';
import { CambiarContrasenaPage } from './cambiar-contrasena-page';

function createUsersStub(overrides: Partial<UserManagementClient> = {}): UserManagementClient {
  return {
    listUsers: () => Promise.resolve({ ok: true, data: { users: [] } }),
    createUser: () => Promise.reject(new Error('no usado')),
    updateUser: () => Promise.reject(new Error('no usado')),
    deactivateUser: () => Promise.reject(new Error('no usado')),
    reactivateUser: () => Promise.reject(new Error('no usado')),
    resetUserPassword: () => Promise.reject(new Error('no usado')),
    changeOwnPassword: () => Promise.resolve({ ok: true, data: { passwordChanged: true } }),
    ...overrides,
  };
}

function renderPage(client: UserManagementClient = createUsersStub()): void {
  render(
    <SessionProvider initialState={SIGNED_IN_STATE}>
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route element={<RequireSession />}>
            <Route index element={<CambiarContrasenaPage client={client} />} />
          </Route>
          <Route path="/iniciar-sesion" element={<h1>Iniciar sesión</h1>} />
        </Routes>
      </MemoryRouter>
    </SessionProvider>,
  );
}

function fill(currentPassword: string, newPassword: string): void {
  fireEvent.change(screen.getByLabelText('Contraseña actual'), {
    target: { value: currentPassword },
  });
  fireEvent.change(screen.getByLabelText('Nueva contraseña'), { target: { value: newPassword } });
}

function submit(): void {
  fireEvent.click(screen.getByRole('button', { name: 'Cambiar contraseña' }));
}

describe('CambiarContrasenaPage', () => {
  it('asks for the current password and the new one, with no email', () => {
    renderPage();

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Cambiar contraseña');
    expect(screen.getByLabelText('Contraseña actual')).toBeTruthy();
    expect(screen.getByLabelText('Nueva contraseña')).toBeTruthy();
    expect(screen.queryByLabelText(/correo/i)).toBeNull();
  });

  it('reports each empty field next to it without calling the API', () => {
    const changeOwnPassword = vi.fn(() =>
      Promise.resolve({ ok: true as const, data: { passwordChanged: true as const } }),
    );
    renderPage(createUsersStub({ changeOwnPassword }));

    submit();

    expect(screen.getByLabelText('Contraseña actual').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText(IDENTITY_VALIDATION_MESSAGES.currentPasswordRequired)).toBeTruthy();
    expect(screen.getByText(IDENTITY_VALIDATION_MESSAGES.newPasswordRequired)).toBeTruthy();
    expect(changeOwnPassword).not.toHaveBeenCalled();
  });

  it('changes the own password with the contract body and clears the form', async () => {
    const changeOwnPassword = vi.fn(() =>
      Promise.resolve({ ok: true as const, data: { passwordChanged: true as const } }),
    );
    renderPage(createUsersStub({ changeOwnPassword }));

    fill('secreta', 'nueva-secreta');
    submit();

    expect(await screen.findByRole('status')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Tu contraseña se cambió');
    expect(changeOwnPassword).toHaveBeenCalledWith({
      currentPassword: 'secreta',
      newPassword: 'nueva-secreta',
    });
    expect(screen.getByLabelText<HTMLInputElement>('Contraseña actual').value).toBe('');
  });

  it('shows a wrong current password next to the field', async () => {
    const message = IDENTITY_ERROR_MESSAGES.currentPasswordWrong;
    const changeOwnPassword = vi.fn(() =>
      Promise.resolve(
        httpFailure(
          400,
          IDENTITY_ERROR_CODES.validation,
          'La solicitud tiene datos inválidos.',
          [message],
          [{ field: 'currentPassword', message }],
        ),
      ),
    );
    renderPage(createUsersStub({ changeOwnPassword }));

    fill('mala', 'nueva-secreta');
    submit();

    expect(await screen.findByText(message)).toBeTruthy();
    const current = screen.getByLabelText('Contraseña actual');
    expect(current.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById('own-current-password-error')?.textContent).toBe(message);
  });

  it('asks to retry later when the change is throttled', async () => {
    const changeOwnPassword = vi.fn(() =>
      Promise.resolve(httpFailure(429, IDENTITY_ERROR_CODES.throttled)),
    );
    renderPage(createUsersStub({ changeOwnPassword }));

    fill('mala', 'nueva-secreta');
    submit();

    expect((await screen.findByRole('alert')).textContent).toBe(THROTTLED_MESSAGE);
  });

  it('says the password may already be changed when no answer arrives', async () => {
    const changeOwnPassword = vi.fn(() => Promise.resolve(unreachableFailure()));
    renderPage(createUsersStub({ changeOwnPassword }));

    fill('secreta', 'nueva-secreta');
    submit();

    // S32: without an answer the change may already have happened, so the
    // screen never calls it a plain failure.
    expect((await screen.findByRole('alert')).textContent).toBe(PASSWORD_CHANGE_UNKNOWN_MESSAGE);
    expect(screen.queryByText(IDENTITY_ERROR_MESSAGES.currentPasswordWrong)).toBeNull();
  });

  it('says the password may already be changed when the answer cannot be read', async () => {
    const changeOwnPassword = vi.fn(() => Promise.resolve(unexpectedFailure()));
    renderPage(createUsersStub({ changeOwnPassword }));

    fill('secreta', 'nueva-secreta');
    submit();

    expect((await screen.findByRole('alert')).textContent).toBe(PASSWORD_CHANGE_UNKNOWN_MESSAGE);
  });

  it('returns to the login when the API answers 401', async () => {
    const changeOwnPassword = vi.fn(() =>
      Promise.resolve(httpFailure(401, IDENTITY_ERROR_CODES.unauthenticated)),
    );
    renderPage(createUsersStub({ changeOwnPassword }));

    fill('secreta', 'nueva-secreta');
    submit();

    expect((await screen.findByRole('heading', { level: 1, name: 'Iniciar sesión' })).textContent).toBe(
      'Iniciar sesión',
    );
  });

  it('keeps 44 px targets on every control', () => {
    renderPage();

    for (const control of [
      screen.getByLabelText('Contraseña actual'),
      screen.getByLabelText('Nueva contraseña'),
      screen.getByRole('button', { name: 'Cambiar contraseña' }),
    ]) {
      expect((control.getAttribute('class') ?? '').split(/\s+/)).toContain('min-h-touch');
    }
  });
});
