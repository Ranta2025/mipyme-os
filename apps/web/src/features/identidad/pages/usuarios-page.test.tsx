import {
  IDENTITY_ERROR_CODES,
  IDENTITY_ERROR_MESSAGES,
  IDENTITY_VALIDATION_MESSAGES,
  type SessionResponse,
  type UserSummary,
} from '@mipyme-os/contracts';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { ApiResult } from '../../../shared/api/api-result';
import type { UserManagementClient } from '../../../shared/api/identity-client';
import { SessionProvider } from '../../../shared/session/session-provider';
import {
  TEST_SESSION,
  httpFailure,
  unreachableFailure,
} from '../../../test/identity-fixtures';
import { renderApp } from '../../../test/render-app';
import {
  PASSWORD_CHANGE_UNKNOWN_MESSAGE,
  UNREACHABLE_MESSAGE,
  resetPasswordTargetMessage,
} from '../lib/copy';
import { SessionMenu } from '../ui/session-menu';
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
  const item = screen
    .getAllByText(fullName)
    .map((node) => node.closest('li'))
    .find((element): element is HTMLLIElement => element !== null);
  if (item === undefined) {
    throw new Error(`falta la fila de ${fullName}`);
  }
  return item;
}

/** One request whose answer the test releases when it wants to. */
interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * The page next to the real session header, so a change of the signed-in user
 * is asserted where the user sees it (S31).
 */
function renderPageWithHeader(client: UserManagementClient = createUsersStub()): void {
  render(
    <SessionProvider initialState={{ status: 'authenticated', session: TEST_SESSION }}>
      <MemoryRouter initialEntries={['/']}>
        <header aria-label="Sesión">
          <SessionMenu />
        </header>
        <UsuariosPage client={client} />
      </MemoryRouter>
    </SessionProvider>,
  );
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

  it('applies a form answer only to the panel that sent it', async () => {
    const pendingUpdate = deferred<ApiResult<{ readonly user: UserSummary }>>();
    const updateUser = vi.fn(() => pendingUpdate.promise);
    renderPage(createUsersStub({ updateUser }));
    await screen.findByText('Carla Díaz');

    fireEvent.click(within(row('Carla Díaz')).getByRole('button', { name: 'Editar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    fireEvent.click(
      within(row('Darío Gil')).getByRole('button', { name: 'Restablecer contraseña' }),
    );
    expect(screen.getByRole('heading', { level: 2, name: 'Restablecer contraseña' })).toBeTruthy();

    await act(async () => {
      pendingUpdate.resolve({
        ok: true,
        data: { user: { ...USERS[2]!, fullName: 'Carla Díaz Gil' } },
      });
      await Promise.resolve();
    });

    // The answer belongs to Carla's edit panel: Darío's reset panel stays open,
    // with its own action, and only the notice of the finished action changes.
    expect(screen.getByRole('heading', { level: 2, name: 'Restablecer contraseña' })).toBeTruthy();
    expect(screen.getByLabelText('Nueva contraseña')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Usuario actualizado.');
  });

  it('keeps a late form error out of another user’s panel', async () => {
    const pendingUpdate = deferred<ApiResult<{ readonly user: UserSummary }>>();
    const updateUser = vi.fn(() => pendingUpdate.promise);
    renderPage(createUsersStub({ updateUser }));
    await screen.findByText('Carla Díaz');

    fireEvent.click(within(row('Carla Díaz')).getByRole('button', { name: 'Editar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo usuario' }));

    const message = IDENTITY_VALIDATION_MESSAGES.fullNameRequired;
    await act(async () => {
      pendingUpdate.resolve(
        httpFailure(
          400,
          IDENTITY_ERROR_CODES.validation,
          'La solicitud tiene datos inválidos.',
          [message],
          [{ field: 'fullName', message }],
        ),
      );
      await Promise.resolve();
    });

    // The rejected panel is gone: its message goes to the page, never next to
    // an input of the panel that is open now (S31).
    expect(screen.getByRole('alert').textContent).toBe(message);
    expect(screen.getByLabelText('Nombre completo').getAttribute('aria-invalid')).toBeNull();
    expect(screen.getByRole('heading', { level: 2, name: 'Nuevo usuario' })).toBeTruthy();
  });

  it('clears the previous notice when a new action fails', async () => {
    const deactivateUser = vi.fn(() =>
      Promise.resolve({ ok: true as const, data: { user: { ...USERS[2]!, isActive: false } } }),
    );
    const reactivateUser = vi.fn(() => Promise.resolve(unreachableFailure()));
    renderPage(createUsersStub({ deactivateUser, reactivateUser }));
    await screen.findByText('Carla Díaz');

    fireEvent.click(within(row('Carla Díaz')).getByRole('button', { name: 'Desactivar' }));
    expect((await screen.findByRole('status')).textContent).toBe('Usuario desactivado.');

    fireEvent.click(within(row('Darío Gil')).getByRole('button', { name: 'Reactivar' }));

    expect((await screen.findByRole('alert')).textContent).toBe(UNREACHABLE_MESSAGE);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('starts no second change while one is pending', async () => {
    const pendingDeactivation = deferred<ApiResult<{ readonly user: UserSummary }>>();
    const deactivateUser = vi.fn(() => pendingDeactivation.promise);
    const reactivateUser = vi.fn(() =>
      Promise.resolve({ ok: true as const, data: { user: { ...USERS[3]!, isActive: true } } }),
    );
    renderPage(createUsersStub({ deactivateUser, reactivateUser }));
    await screen.findByText('Carla Díaz');

    fireEvent.click(within(row('Carla Díaz')).getByRole('button', { name: 'Desactivar' }));

    // Every control that would send a change is out while one is in flight.
    expect(
      within(row('Darío Gil')).getByRole('button', { name: 'Reactivar' }).hasAttribute('disabled'),
    ).toBe(true);
    fireEvent.click(within(row('Carla Díaz')).getByRole('button', { name: 'Editar' }));
    expect(screen.getByRole('button', { name: 'Guardar cambios' }).hasAttribute('disabled')).toBe(
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(reactivateUser).not.toHaveBeenCalled();

    await act(async () => {
      pendingDeactivation.resolve({ ok: true, data: { user: { ...USERS[2]!, isActive: false } } });
      await Promise.resolve();
    });

    expect((await screen.findByRole('status')).textContent).toBe('Usuario desactivado.');
  });

  it('names the user whose password is being reset', async () => {
    renderPage();
    await screen.findByText('Carla Díaz');

    fireEvent.click(
      within(row('Carla Díaz')).getByRole('button', { name: 'Restablecer contraseña' }),
    );

    expect(screen.getByText(resetPasswordTargetMessage('Carla Díaz', 'carla'))).toBeTruthy();
  });

  it('says a reset password may already be changed when no answer arrives', async () => {
    const resetUserPassword = vi.fn(() => Promise.resolve(unreachableFailure()));
    renderPage(createUsersStub({ resetUserPassword }));
    await screen.findByText('Carla Díaz');

    fireEvent.click(
      within(row('Carla Díaz')).getByRole('button', { name: 'Restablecer contraseña' }),
    );
    fireEvent.change(screen.getByLabelText('Nueva contraseña'), {
      target: { value: 'otra-clave' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar contraseña' }));

    // S32: without an answer the panel does not claim the change failed.
    expect((await screen.findByRole('alert')).textContent).toBe(PASSWORD_CHANGE_UNKNOWN_MESSAGE);
  });

  it('shows the new owner name in the session after renaming themselves', async () => {
    const updateUser = vi.fn(() =>
      Promise.resolve({
        ok: true as const,
        data: { user: { ...USERS[0]!, fullName: 'Ana Pérez Gil' } },
      }),
    );
    renderPageWithHeader(createUsersStub({ updateUser }));
    await screen.findAllByText('Ana Pérez');

    fireEvent.click(within(row('Ana Pérez')).getByRole('button', { name: 'Editar' }));
    fireEvent.change(screen.getByLabelText('Nombre completo'), {
      target: { value: 'Ana Pérez Gil' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    const header = screen.getByRole('banner', { name: 'Sesión' });
    expect(await within(header).findByText('Ana Pérez Gil')).toBeTruthy();
    expect(updateUser).toHaveBeenCalledWith('user-1', { fullName: 'Ana Pérez Gil', role: 'owner' });
  });
});
