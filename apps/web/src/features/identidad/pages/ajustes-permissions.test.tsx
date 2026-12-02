import type { SessionResponse, UserSummary } from '@mipyme-os/contracts';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TEST_SESSION } from '../../../test/identity-fixtures';
import { renderApp } from '../../../test/render-app';

function withRole(role: SessionResponse['user']['role']): SessionResponse {
  return { ...TEST_SESSION, user: { ...TEST_SESSION.user, role } };
}

const open = (path: string, role: SessionResponse['user']['role']): void => {
  renderApp(path, { session: { status: 'authenticated', session: withRole(role) } });
};

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

/** Bodies of the PATCH requests the screen sent, in order. */
function patchBodies(fetchMock: { mock: { calls: unknown[][] } }): unknown[] {
  const bodies: unknown[] = [];
  for (const call of fetchMock.mock.calls) {
    const init = call[1] as RequestInit | undefined;
    if (init?.method === 'PATCH' && typeof init.body === 'string') {
      bodies.push(JSON.parse(init.body));
    }
  }
  return bodies;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Ajustes offers the branches, audit and backups screens (S39, S42, S52)', () => {
  it('offers the three entries to the owner', () => {
    open('/ajustes', 'owner');

    expect(screen.getByRole('link', { name: 'Abrir sucursales' }).getAttribute('href')).toBe(
      '/ajustes?vista=sucursales',
    );
    expect(screen.getByRole('link', { name: 'Abrir auditoría' }).getAttribute('href')).toBe(
      '/ajustes?vista=auditoria',
    );
    expect(screen.getByRole('link', { name: 'Abrir respaldos' }).getAttribute('href')).toBe(
      '/ajustes?vista=respaldos',
    );
  });

  it('offers the branches and backups entries to the admin, but never the audit one', () => {
    open('/ajustes', 'admin');

    expect(screen.getByRole('link', { name: 'Abrir sucursales' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Abrir respaldos' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Abrir auditoría' })).toBeNull();
  });

  it.each(['cashier', 'warehouse'] as const)('offers none of the entries to a %s', (role) => {
    open('/ajustes', role);

    expect(screen.queryByRole('link', { name: 'Abrir sucursales' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Abrir auditoría' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Abrir respaldos' })).toBeNull();
  });
});

describe('Ajustes follows the S11 matrix (S17)', () => {
  it.each(['cashier', 'warehouse'] as const)('does not offer the user list to a %s', (role) => {
    open('/ajustes', role);

    expect(screen.queryByRole('link', { name: 'Abrir usuarios' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Cambiar contraseña' })).toBeTruthy();
  });

  it.each(['owner', 'admin'] as const)('offers the user list to the %s', (role) => {
    open('/ajustes', role);

    expect(screen.getByRole('link', { name: 'Abrir usuarios' })).toBeTruthy();
  });

  it('lets the owner edit their own full name', async () => {
    const me = TEST_SESSION.user;
    const edited: UserSummary = {
      id: me.id,
      fullName: 'Ana Pérez Gómez',
      username: me.username,
      role: 'owner',
      isActive: true,
    };
    const fetchMock = vi.fn((_input: unknown, init?: RequestInit) =>
      Promise.resolve(
        jsonResponse(
          init?.method === 'PATCH'
            ? { user: edited }
            : { users: [{ ...edited, fullName: me.fullName }] },
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    open('/ajustes?vista=usuarios', 'owner');

    fireEvent.click(await screen.findByRole('button', { name: 'Editar' }));

    // The own row shows the role but never offers to change it (S11).
    const form = screen.getByRole('button', { name: 'Guardar cambios' }).closest('form');
    if (form === null) {
      throw new Error('el panel de edición debe ser un formulario');
    }
    expect(screen.queryByLabelText('Rol')).toBeNull();
    expect(within(form).getByText('Propietario')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Nombre completo'), {
      target: { value: 'Ana Pérez Gómez' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    await waitFor(() => {
      expect(patchBodies(fetchMock)).toHaveLength(1);
    });
    // The new name goes out and the owner role stays as it was: the API keeps
    // the single owner (S11).
    expect(patchBodies(fetchMock)[0]).toEqual({ fullName: 'Ana Pérez Gómez', role: 'owner' });
  });
});
