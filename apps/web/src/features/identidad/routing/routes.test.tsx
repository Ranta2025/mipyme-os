import { IDENTITY_ERROR_CODES } from '@mipyme-os/contracts';
import { act, fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  OFFLINE_HELP_LINK_LABEL,
  SESSION_LOADING_MESSAGE,
  SESSION_UNEXPECTED_TITLE,
  SESSION_UNREACHABLE_TITLE,
} from '../lib/copy';
import { IDENTITY_ROUTES } from '../lib/routes';
import {
  ANONYMOUS_LOGIN_STATE,
  ANONYMOUS_SETUP_STATE,
  SIGNED_IN_STATE,
  TEST_SESSION,
  UNEXPECTED_STATE,
  UNREACHABLE_STATE,
  createIdentityStub,
  httpFailure,
} from '../../../test/identity-fixtures';
import { renderApp } from '../../../test/render-app';

describe('identity routes', () => {
  it('asks for the first-run setup while no business exists', () => {
    renderApp('/', { session: ANONYMOUS_SETUP_STATE });

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Configuración inicial');
    expect(screen.queryByRole('navigation', { name: 'Menú principal' })).toBeNull();
  });

  it('asks for the login once the business exists', () => {
    renderApp('/', { session: ANONYMOUS_LOGIN_STATE });

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Iniciar sesión');
    expect(screen.queryByRole('navigation', { name: 'Menú principal' })).toBeNull();
  });

  it('sends a protected screen to the login without a session', () => {
    renderApp('/inventario', { session: ANONYMOUS_LOGIN_STATE });

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Iniciar sesión');
  });

  it('sends the login screen to the first-run setup while no business exists', () => {
    renderApp(IDENTITY_ROUTES.login, { session: ANONYMOUS_SETUP_STATE });

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Configuración inicial');
  });

  it('sends a signed-in user away from the login screen', () => {
    renderApp(IDENTITY_ROUTES.login, { session: SIGNED_IN_STATE });

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Inicio');
  });

  it('sends a signed-in user away from the first-run setup', () => {
    renderApp(IDENTITY_ROUTES.setup, { session: SIGNED_IN_STATE });

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Inicio');
  });

  it('shows a loading notice while the session is checked', () => {
    renderApp('/', { session: { status: 'loading' } });

    expect(screen.getByRole('status').textContent).toBe(SESSION_LOADING_MESSAGE);
  });

  it('replaces every screen with the unreachable notice when the API does not answer', () => {
    renderApp('/inventario', { session: UNREACHABLE_STATE });

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(SESSION_UNREACHABLE_TITLE);
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeTruthy();
  });

  it('links the offline help from the unreachable notice', () => {
    renderApp('/', { session: UNREACHABLE_STATE });

    const link = screen.getByRole('link', { name: OFFLINE_HELP_LINK_LABEL });
    expect(link.getAttribute('href')).toBe(IDENTITY_ROUTES.offline);
  });

  it.each(['/', IDENTITY_ROUTES.login, IDENTITY_ROUTES.setup])(
    'replaces %s with the unexpected notice when the API answer is unusable',
    (path) => {
      renderApp(path, { session: UNEXPECTED_STATE });

      // The request arrived, so no screen may claim the server is down (S26).
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(SESSION_UNEXPECTED_TITLE);
      expect(screen.queryByText(SESSION_UNREACHABLE_TITLE)).toBeNull();
      expect(screen.getByRole('link', { name: OFFLINE_HELP_LINK_LABEL })).toBeTruthy();
    },
  );

  it('keeps the offline help reachable when the API is down at boot', () => {
    renderApp(IDENTITY_ROUTES.offline, { session: UNREACHABLE_STATE });

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Sin conexión');
    expect(screen.getByRole('button', { name: 'Comprobar de nuevo' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Menú principal' })).toBeNull();
  });

  it('keeps the shell around the offline help of a signed-in user', () => {
    renderApp(IDENTITY_ROUTES.offline, { session: SIGNED_IN_STATE });

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Sin conexión');
    expect(screen.getByRole('navigation', { name: 'Menú principal' })).toBeTruthy();
  });

  it('retries the session check from the unreachable notice', async () => {
    const session = vi.fn(() => Promise.resolve({ ok: true as const, data: TEST_SESSION }));
    renderApp('/', { session: UNREACHABLE_STATE, identity: createIdentityStub({ session }) });

    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));

    expect((await screen.findByRole('heading', { level: 1, name: 'Inicio' })).textContent).toBe(
      'Inicio',
    );
    expect(session).toHaveBeenCalledTimes(1);
  });

  it('returns to the login when the session stops being valid', async () => {
    const session = vi.fn(() =>
      Promise.resolve(httpFailure(401, IDENTITY_ERROR_CODES.unauthenticated)),
    );
    renderApp('/', { session: SIGNED_IN_STATE, identity: createIdentityStub({ session }) });

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });

    expect(
      (await screen.findByRole('heading', { level: 1, name: 'Iniciar sesión' })).textContent,
    ).toBe('Iniciar sesión');
  });
});
