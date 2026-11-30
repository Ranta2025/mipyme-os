import {
  IDENTITY_ERROR_CODES,
  IDENTITY_ERROR_MESSAGES,
  IDENTITY_VALIDATION_MESSAGES,
  type SessionResponse,
  type UserSummary,
} from '@mipyme-os/contracts';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { UserManagementClient } from '../../../shared/api/identity-client';
import { SessionProvider } from '../../../shared/session/session-provider';
import {
  TEST_SESSION,
  httpFailure,
  unreachableFailure,
} from '../../../test/identity-fixtures';
import { renderApp } from '../../../test/render-app';
import { UNREACHABLE_MESSAGE } from '../lib/copy';
import { RequireSession } from '../routing/require-session';
import { UsuariosPage } from './usuarios-page';

const USERS: readonly UserSummary[] = [
  { id: 'user-1', fullName: 'Ana Pérez', username: 'ana', role: 'owner', isActive: true },
  { id: 'user-2', fullName: 'Beto Ruiz', username: 'beto', role: 'admin', isActive: true },
  { id: 'user-3', fullName: 'Carla Díaz', username: 'carla', role: 'cashier', isActive: true },
  { id: 'user-4', fullName: 'Darío Gil', username: 'dario', role: 'warehouse', isActive: false },
];

function withRole(role: SessionResponse['user']['role']): SessionResponse {
  return { ...TEST_SESSION, user: { ...TEST_SESSION.user, role } };
}

function createUsersStub(overrides: Partial<UserManagementClient> = {}): UserManagementClient {
  return {
    listUsers: () => Promise.resolve({ ok: true, data: { users: USERS } }),
    createUser: () =>
      Promise.resolve({
        ok: true,
        data: {
          user: {
            id: 'user-5',
            fullName: 'Elena Soto',
            username: 'elena',
            role: 'cashier',
            isActive: true,
          },
        },
      }),
    updateUser: () =>
      Promise.resolve({
        ok: true,
        data: { user: { ...USERS[2]!, fullName: 'Carla Díaz', role: 'warehouse' } },
      }),
    deactivateUser: () =>
      Promise.resolve({ ok: true, data: { user: { ...USERS[2]!, isActive: false } } }),
    reactivateUser: () =>
      Promise.resolve({ ok: true, data: { user: { ...USERS[3]!, isActive: true } } }),
    resetUserPassword: () => Promise.resolve({ ok: true, data: { passwordChanged: true } }),
    changeOwnPassword: () => Promise.resolve({ ok: true, data: { passwordChanged: true } }),
    ...overrides,
  };
}

function renderPage(
  client: UserManagementClient = createUsersStub(),
  session: SessionResponse = TEST_SESSION,
): void {
  render(
    <SessionProvider initialState={{ status: 'authenticated', session }}>
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route element={<RequireSession />}>
            <Route index element={<UsuariosPage client={client} />} />
          </Route>
          <Route path="/iniciar-sesion" element={<h1>Iniciar sesión</h1>} />
        </Routes>
      </MemoryRouter>
    </SessionProvider>,
  );
}

function row(fullName: string): HTMLElement {
  const item = screen.getByText(fullName).closest('li');
  if (item === null) {
    throw new Error(`falta la fila de ${fullName}`);
  }
  return item;
}

describe('UsuariosPage', () => {
  it('lists every user with role and active state', async () => {
    renderPage();

    expect(await screen.findByText('Beto Ruiz')).toBeTruthy();
    expect(within(row('Beto Ruiz')).getByText('Administrador')).toBeTruthy();
    expect(within(row('Darío Gil')).getByText('Inactivo')).toBeTruthy();
    expect(screen.getByText('carla')).toBeTruthy();
  });

  it('hides the actions an admin may not use on another admin', async () => {
    renderPage(createUsersStub(), withRole('admin'));
    await screen.findByText('Beto Ruiz');

    expect(within(row('Beto Ruiz')).queryByRole('button', { name: 'Editar' })).toBeNull();
    expect(within(row('Beto Ruiz')).queryByRole('button', { name: 'Restablecer contraseña' })).toBeNull();
    expect(within(row('Carla Díaz')).getByRole('button', { name: 'Editar' })).toBeTruthy();
  });

  it('shows only the full-name action on the owner row', async () => {
    renderPage();
    await screen.findByText('Ana Pérez');

    // The owner's own row carries the full name only: no role change, no
    // deactivation, no manager password reset (S11, S17).
    const ownerRow = row('Ana Pérez');
    expect(within(ownerRow).getByRole('button', { name: 'Editar' })).toBeTruthy();
    expect(within(ownerRow).getAllByRole('button')).toHaveLength(1);
  });

  it('shows a no-permission screen when the URL is opened without the capability', () => {
    renderApp('/ajustes?vista=usuarios', { session: { status: 'authenticated', session: withRole('cashier') } });

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('No tienes permiso');
    expect(screen.queryByRole('heading', { name: 'Usuarios' })).toBeNull();
  });

  it('creates a user with the contract payload', async () => {
    const createUser = vi.fn(() =>
      Promise.resolve({
        ok: true as const,
        data: {
          user: {
            id: 'user-5',
            fullName: 'Elena Soto',
            username: 'elena',
            role: 'cashier' as const,
            isActive: true,
          },
        },
      }),
    );
    renderPage(createUsersStub({ createUser }));
    await screen.findByText('Ana Pérez');

    fireEvent.click(screen.getByRole('button', { name: 'Nuevo usuario' }));
    fireEvent.change(screen.getByLabelText('Nombre completo'), { target: { value: 'Elena Soto' } });
    fireEvent.change(screen.getByLabelText('Nombre de usuario'), { target: { value: 'elena' } });
    fireEvent.change(screen.getByLabelText('Rol'), { target: { value: 'cashier' } });
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'clave-123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear usuario' }));

    expect(await screen.findByText('Elena Soto')).toBeTruthy();
    expect(createUser).toHaveBeenCalledWith({
      fullName: 'Elena Soto',
      username: 'elena',
      role: 'cashier',
      password: 'clave-123',
    });
    expect(screen.getByRole('status').textContent).toContain('Usuario creado');
  });

  it('edits the full name and the role of a cashier', async () => {
    const updateUser = vi.fn(() =>
      Promise.resolve({
        ok: true as const,
        data: { user: { ...USERS[2]!, fullName: 'Carla Díaz Gil', role: 'warehouse' as const } },
      }),
    );
    renderPage(createUsersStub({ updateUser }));
    await screen.findByText('Carla Díaz');

    fireEvent.click(within(row('Carla Díaz')).getByRole('button', { name: 'Editar' }));
    fireEvent.change(screen.getByLabelText('Nombre completo'), {
      target: { value: 'Carla Díaz Gil' },
    });
    fireEvent.change(screen.getByLabelText('Rol'), { target: { value: 'warehouse' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    expect(updateUser).toHaveBeenCalledWith('user-3', {
      fullName: 'Carla Díaz Gil',
      role: 'warehouse',
    });
    expect((await screen.findByText('Carla Díaz Gil')).textContent).toBe('Carla Díaz Gil');
  });

  it('deactivates and reactivates the users it may manage', async () => {
    const deactivateUser = vi.fn(() =>
      Promise.resolve({ ok: true as const, data: { user: { ...USERS[2]!, isActive: false } } }),
    );
    const reactivateUser = vi.fn(() =>
      Promise.resolve({ ok: true as const, data: { user: { ...USERS[3]!, isActive: true } } }),
    );
    renderPage(createUsersStub({ deactivateUser, reactivateUser }));
    await screen.findByText('Carla Díaz');

    fireEvent.click(within(row('Carla Díaz')).getByRole('button', { name: 'Desactivar' }));
    expect(deactivateUser).toHaveBeenCalledWith('user-3');
    expect((await screen.findByText('Usuario desactivado.')).textContent).toBe(
      'Usuario desactivado.',
    );

    fireEvent.click(within(row('Darío Gil')).getByRole('button', { name: 'Reactivar' }));
    expect(reactivateUser).toHaveBeenCalledWith('user-4');
  });

  it('resets the password of a managed user', async () => {
    const resetUserPassword = vi.fn(() =>
      Promise.resolve({ ok: true as const, data: { passwordChanged: true as const } }),
    );
    renderPage(createUsersStub({ resetUserPassword }));
    await screen.findByText('Carla Díaz');

    fireEvent.click(
      within(row('Carla Díaz')).getByRole('button', { name: 'Restablecer contraseña' }),
    );
    fireEvent.change(screen.getByLabelText('Nueva contraseña'), {
      target: { value: 'otra-clave' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar contraseña' }));

    expect(resetUserPassword).toHaveBeenCalledWith('user-3', { password: 'otra-clave' });
    expect(await screen.findByRole('status')).toBeTruthy();
  });

  it('shows a taken username next to the username field', async () => {
    const message = IDENTITY_ERROR_MESSAGES.usernameTaken;
    const createUser = vi.fn(() =>
      Promise.resolve(
        httpFailure(409, IDENTITY_ERROR_CODES.usernameTaken, message, [message], [
          { field: 'username', message },
        ]),
      ),
    );
    renderPage(createUsersStub({ createUser }));
    await screen.findByText('Ana Pérez');

    fireEvent.click(screen.getByRole('button', { name: 'Nuevo usuario' }));
    fireEvent.change(screen.getByLabelText('Nombre completo'), { target: { value: 'Elena Soto' } });
    fireEvent.change(screen.getByLabelText('Nombre de usuario'), { target: { value: 'ana' } });
    fireEvent.change(screen.getByLabelText('Rol'), { target: { value: 'cashier' } });
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'clave-123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear usuario' }));

    expect(await screen.findByText(message)).toBeTruthy();
    const username = screen.getByLabelText('Nombre de usuario');
    expect(username.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById('user-username-error')?.textContent).toBe(message);
  });

  it('reports an unreachable API instead of an empty list', async () => {
    renderPage(createUsersStub({ listUsers: () => Promise.resolve(unreachableFailure()) }));

    expect(await screen.findByText(UNREACHABLE_MESSAGE)).toBeTruthy();
  });

  it('returns to the login when the list answers 401', async () => {
    renderPage(
      createUsersStub({
        listUsers: () => Promise.resolve(httpFailure(401, IDENTITY_ERROR_CODES.unauthenticated)),
      }),
    );

    expect((await screen.findByRole('heading', { level: 1, name: 'Iniciar sesión' })).textContent).toBe(
      'Iniciar sesión',
    );
  });

  it('returns to the login when a manager action answers 401', async () => {
    const deactivateUser = vi.fn(() =>
      Promise.resolve(httpFailure(401, IDENTITY_ERROR_CODES.unauthenticated)),
    );
    renderPage(createUsersStub({ deactivateUser }));
    await screen.findByText('Carla Díaz');

    fireEvent.click(within(row('Carla Díaz')).getByRole('button', { name: 'Desactivar' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Iniciar sesión' })).toBeTruthy();
  });

  it('validates the empty create fields next to each input', async () => {
    const createUser = vi.fn(() =>
      Promise.resolve({ ok: true as const, data: { user: USERS[2]! } }),
    );
    renderPage(createUsersStub({ createUser }));
    await screen.findByText('Ana Pérez');

    fireEvent.click(screen.getByRole('button', { name: 'Nuevo usuario' }));
    fireEvent.click(screen.getByRole('button', { name: 'Crear usuario' }));

    expect(screen.getByText(IDENTITY_VALIDATION_MESSAGES.fullNameRequired)).toBeTruthy();
    expect(screen.getByText(IDENTITY_VALIDATION_MESSAGES.usernameRequired)).toBeTruthy();
    expect(screen.getByText(IDENTITY_VALIDATION_MESSAGES.passwordRequired)).toBeTruthy();
    expect(createUser).not.toHaveBeenCalled();
  });
});
