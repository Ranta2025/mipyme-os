import { IDENTITY_ERROR_CODES, IDENTITY_ERROR_MESSAGES } from '@mipyme-os/contracts';
import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { IDENTITY_ROUTES } from '../lib/routes';
import { THROTTLED_MESSAGE, UNREACHABLE_MESSAGE } from '../lib/copy';
import { LOGIN_FIELD_MESSAGES } from '../lib/validation';
import {
  ANONYMOUS_LOGIN_STATE,
  TEST_SESSION,
  createIdentityStub,
  httpFailure,
  unreachableFailure,
} from '../../../test/identity-fixtures';
import { renderApp } from '../../../test/render-app';
import type { IdentityClient } from '../../../shared/api/identity-client';

function renderLogin(identity: IdentityClient = createIdentityStub()): void {
  renderApp(IDENTITY_ROUTES.login, { identity, session: ANONYMOUS_LOGIN_STATE });
}

function fill(username: string, password: string): void {
  fireEvent.change(screen.getByLabelText('Nombre de usuario'), { target: { value: username } });
  fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: password } });
}

function submit(): void {
  fireEvent.click(screen.getByRole('button', { name: 'Entrar' }));
}

function alertText(): string {
  return screen.getByRole('alert').textContent ?? '';
}

describe('IniciarSesionPage', () => {
  it('renders one field per credential and no shell navigation', () => {
    renderLogin();

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Iniciar sesión');
    expect(screen.getByLabelText('Nombre de usuario')).toBeTruthy();
    expect(screen.getByLabelText('Contraseña')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Entrar' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Menú principal' })).toBeNull();
  });

  it('reports each empty field next to its input without calling the API', () => {
    const login = vi.fn(() => Promise.resolve({ ok: true as const, data: TEST_SESSION }));
    renderLogin(createIdentityStub({ login }));

    submit();

    const username = screen.getByLabelText('Nombre de usuario');
    expect(username.getAttribute('aria-invalid')).toBe('true');
    expect(username.getAttribute('aria-describedby')).toBe('login-username-error');
    expect(document.getElementById('login-username-error')?.textContent).toBe(
      LOGIN_FIELD_MESSAGES.username,
    );
    expect(screen.getByText(LOGIN_FIELD_MESSAGES.password)).toBeTruthy();
    expect(login).not.toHaveBeenCalled();
  });

  it('signs in with the trimmed username and password', async () => {
    const login = vi.fn(() => Promise.resolve({ ok: true as const, data: TEST_SESSION }));
    renderLogin(createIdentityStub({ login }));

    fill('  ana  ', 'secreta');
    submit();

    expect((await screen.findByRole('heading', { level: 1, name: 'Inicio' })).textContent).toBe(
      'Inicio',
    );
    expect(login).toHaveBeenCalledWith({ username: 'ana', password: 'secreta' });
  });

  it.each(['Usuario no encontrado.', 'Contraseña incorrecta.', 'El usuario está inactivo.'])(
    'shows the single contract message when the API answers 401 with "%s"',
    async (apiMessage) => {
      const login = vi.fn(() =>
        Promise.resolve(httpFailure(401, IDENTITY_ERROR_CODES.invalidCredentials, apiMessage)),
      );
      renderLogin(createIdentityStub({ login }));

      fill('ana', 'mala');
      submit();

      expect(await screen.findByRole('alert')).toBeTruthy();
      expect(alertText()).toBe(IDENTITY_ERROR_MESSAGES.invalidCredentials);
      expect(screen.queryByText(apiMessage)).toBeNull();
    },
  );

  it('asks to retry later when the login is throttled', async () => {
    const login = vi.fn(() => Promise.resolve(httpFailure(429, IDENTITY_ERROR_CODES.throttled)));
    renderLogin(createIdentityStub({ login }));

    fill('ana', 'mala');
    submit();

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(alertText()).toBe(THROTTLED_MESSAGE);
  });

  it('reports the unreachable API instead of a wrong password', async () => {
    const login = vi.fn(() => Promise.resolve(unreachableFailure()));
    renderLogin(createIdentityStub({ login }));

    fill('ana', 'secreta');
    submit();

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(alertText()).toBe(UNREACHABLE_MESSAGE);
    expect(screen.queryByText(IDENTITY_ERROR_MESSAGES.invalidCredentials)).toBeNull();
  });

  it('keeps 44 px targets and a phone-width layout', () => {
    renderLogin();

    for (const control of [
      screen.getByLabelText('Nombre de usuario'),
      screen.getByLabelText('Contraseña'),
      screen.getByRole('button', { name: 'Entrar' }),
    ]) {
      expect((control.getAttribute('class') ?? '').split(/\s+/)).toContain('min-h-touch');
    }
    expect(screen.getByLabelText('Nombre de usuario').getAttribute('class')).toContain('w-full');
  });
});
