import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LOGOUT_FAILED_MESSAGE } from '../../features/identidad/lib/copy';
import { APP_MODULES } from '../../shared/lib/modules';
import {
  SIGNED_IN_STATE,
  createIdentityStub,
  unreachableFailure,
} from '../../test/identity-fixtures';
import { renderApp } from '../../test/render-app';

describe('app shell', () => {
  it('offers a skip link that targets the main landmark', () => {
    renderApp('/');

    const skipLink = screen.getByRole('link', { name: 'Saltar al contenido' });
    expect(skipLink.getAttribute('href')).toBe('#contenido');
    expect(document.getElementById('contenido')?.tagName).toBe('MAIN');
  });

  it('lists every module in the main navigation', () => {
    renderApp('/');

    const nav = screen.getByRole('navigation', { name: 'Menú principal' });
    const links = within(nav).getAllByRole('link');
    expect(links).toHaveLength(APP_MODULES.length);

    for (const appModule of APP_MODULES) {
      expect(within(nav).getByRole('link', { name: appModule.label })).toBeTruthy();
    }
  });

  it('marks the current page in the navigation', () => {
    renderApp('/inventario');

    const nav = screen.getByRole('navigation', { name: 'Menú principal' });
    expect(within(nav).getByRole('link', { name: 'Inventario' }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(
      within(nav).getByRole('link', { name: 'Vender' }).getAttribute('aria-current'),
    ).toBeNull();
  });

  it('opens the mobile drawer and closes it with Escape', () => {
    renderApp('/');

    fireEvent.click(screen.getByRole('button', { name: 'Abrir menú' }));

    const drawer = screen.getByRole('dialog');
    expect(within(drawer).getByRole('navigation', { name: 'Menú principal' })).toBeTruthy();
    expect(within(drawer).getByRole('link', { name: 'Vender' })).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes the drawer from its close button', () => {
    renderApp('/');

    fireEvent.click(screen.getByRole('button', { name: 'Abrir menú' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar menú' }));

    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the theme toggle and connection status in the always-visible header', () => {
    renderApp('/');

    const header = screen.getByRole('banner');
    expect(within(header).getByRole('button', { name: 'Cambiar a tema oscuro' })).toBeTruthy();
    expect(within(header).getByRole('status', { name: 'Estado de conexión' })).toBeTruthy();
  });

  it('shows the offline notice with a link to the offline page when the API is unreachable', async () => {
    renderApp('/', { probe: () => Promise.resolve(false) });

    expect(await screen.findByText(/la api no responde/i)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Ver qué hacer sin conexión' })).toBeTruthy();
  });
});

describe('app shell session', () => {
  it('shows the signed-in user, the role and a logout action in the header', () => {
    renderApp('/', { session: SIGNED_IN_STATE });

    const header = screen.getByRole('banner');
    expect(within(header).getByText('Ana Pérez')).toBeTruthy();
    expect(within(header).getByText('Propietario')).toBeTruthy();
    expect(within(header).getByRole('button', { name: 'Cerrar sesión' })).toBeTruthy();
  });

  it('returns to the login screen after logging out', async () => {
    const logout = vi.fn(() =>
      Promise.resolve({ ok: true as const, data: { loggedOut: true as const } }),
    );
    renderApp('/', { session: SIGNED_IN_STATE, identity: createIdentityStub({ logout }) });

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));

    expect(
      (await screen.findByRole('heading', { level: 1, name: 'Iniciar sesión' })).textContent,
    ).toBe('Iniciar sesión');
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it('keeps the session and explains when the logout cannot reach the API', async () => {
    const logout = vi.fn(() => Promise.resolve(unreachableFailure()));
    renderApp('/', { session: SIGNED_IN_STATE, identity: createIdentityStub({ logout }) });

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe(LOGOUT_FAILED_MESSAGE);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Inicio');
  });
});
