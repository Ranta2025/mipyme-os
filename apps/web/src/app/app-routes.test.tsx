import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { APP_MODULES } from '../shared/lib/modules';
import { renderApp } from '../test/render-app';

describe('app routes', () => {
  it('declares the ten modules of the navigation plan', () => {
    expect(APP_MODULES).toHaveLength(10);
    expect(APP_MODULES.map((appModule) => appModule.label)).toEqual([
      'Inicio',
      'Vender',
      'Inventario',
      'Compras',
      'Clientes',
      'Dinero',
      'Personal',
      'Contabilidad y fisco',
      'Reportes',
      'Ajustes',
    ]);
  });

  it.each(APP_MODULES.map((appModule) => [appModule.label, appModule.path]))(
    'renders the %s placeholder page with a próximamente note',
    (label, path) => {
      renderApp(path);

      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(label);
      expect(screen.getByText(/próximamente/i)).toBeTruthy();
      expect(screen.getByRole('navigation', { name: 'Menú principal' })).toBeTruthy();
    },
  );

  it('renders the Spanish offline fallback page', () => {
    renderApp('/sin-conexion');

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Sin conexión');
    expect(screen.getByRole('button', { name: 'Comprobar de nuevo' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Volver al inicio' })).toBeTruthy();
  });

  it('renders a Spanish not found page for an unknown route', () => {
    renderApp('/no-existe');

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Página no encontrada');
  });
});
