import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { APP_MODULES } from '../../shared/lib/modules';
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
    expect(within(nav).getByRole('link', { name: 'Vender' }).getAttribute('aria-current')).toBeNull();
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
