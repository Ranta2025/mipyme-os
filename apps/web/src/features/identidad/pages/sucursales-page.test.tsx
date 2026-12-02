import {
  IDENTITY_ERROR_CODES,
  IDENTITY_ERROR_MESSAGES,
  IDENTITY_VALIDATION_MESSAGES,
  type BranchSummary,
  type SessionResponse,
} from '@mipyme-os/contracts';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { ApiResult } from '../../../shared/api/api-result';
import type { BranchClient } from '../../../shared/api/identity-client';
import { SessionProvider } from '../../../shared/session/session-provider';
import { TEST_SESSION, httpFailure, unreachableFailure } from '../../../test/identity-fixtures';
import { renderApp } from '../../../test/render-app';
import { RequireSession } from '../routing/require-session';
import {
  BRANCH_CHANGE_UNKNOWN_MESSAGE,
  BRANCH_MAIN_NOTE,
  BRANCH_NO_ADDRESS_LABEL,
  BRANCH_NO_PHONE_LABEL,
  UNREACHABLE_MESSAGE,
} from '../lib/copy';
import { SucursalesPage } from './sucursales-page';

const BRANCHES: readonly BranchSummary[] = [
  {
    id: 'branch-1',
    name: 'Principal',
    address: 'Calle 1 #2',
    phone: '+53 5555 1111',
    isActive: true,
    isMain: true,
  },
  { id: 'branch-2', name: 'Centro', address: null, phone: null, isActive: true, isMain: false },
  {
    id: 'branch-3',
    name: 'Vieja',
    address: 'Avenida 9',
    phone: null,
    isActive: false,
    isMain: false,
  },
];

const NEW_BRANCH: BranchSummary = {
  id: 'branch-4',
  name: 'Norte',
  address: null,
  phone: null,
  isActive: true,
  isMain: false,
};

function withRole(role: SessionResponse['user']['role']): SessionResponse {
  return { ...TEST_SESSION, user: { ...TEST_SESSION.user, role } };
}

function createBranchesStub(overrides: Partial<BranchClient> = {}): BranchClient {
  return {
    listBranches: () => Promise.resolve({ ok: true, data: { branches: BRANCHES } }),
    createBranch: () => Promise.resolve({ ok: true, data: { branch: NEW_BRANCH } }),
    updateBranch: () =>
      Promise.resolve({
        ok: true,
        data: { branch: { ...BRANCHES[1]!, name: 'Centro Histórico' } },
      }),
    deactivateBranch: () =>
      Promise.resolve({ ok: true, data: { branch: { ...BRANCHES[1]!, isActive: false } } }),
    reactivateBranch: () =>
      Promise.resolve({ ok: true, data: { branch: { ...BRANCHES[2]!, isActive: true } } }),
    ...overrides,
  };
}

function renderPage(
  client: BranchClient = createBranchesStub(),
  session: SessionResponse = TEST_SESSION,
): void {
  render(
    <SessionProvider initialState={{ status: 'authenticated', session }}>
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route element={<RequireSession />}>
            <Route index element={<SucursalesPage client={client} />} />
          </Route>
          <Route path="/iniciar-sesion" element={<h1>Iniciar sesión</h1>} />
        </Routes>
      </MemoryRouter>
    </SessionProvider>,
  );
}

function row(name: string): HTMLElement {
  const item = screen
    .getAllByText(name)
    .map((node) => node.closest('li'))
    .find((element): element is HTMLLIElement => element !== null);
  if (item === undefined) {
    throw new Error(`falta la fila de ${name}`);
  }
  return item;
}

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

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

describe('SucursalesPage (S39)', () => {
  it('lists every branch with address, phone, state and the main marker', async () => {
    renderPage();

    expect(await screen.findByText('Centro')).toBeTruthy();
    // The main branch is marked, active, and shows its contact data.
    expect(within(row('Principal')).getAllByText('Principal')).toHaveLength(2);
    expect(within(row('Principal')).getByText('Activa')).toBeTruthy();
    expect(within(row('Principal')).getByText('Calle 1 #2')).toBeTruthy();
    expect(within(row('Principal')).getByText('+53 5555 1111')).toBeTruthy();
    // A branch without contact data says so instead of showing an empty line.
    expect(within(row('Centro')).getByText(BRANCH_NO_ADDRESS_LABEL)).toBeTruthy();
    expect(within(row('Centro')).getByText(BRANCH_NO_PHONE_LABEL)).toBeTruthy();
    // A deactivated branch stays in the list (S35).
    expect(within(row('Vieja')).getByText('Inactiva')).toBeTruthy();
  });

  it('never offers to deactivate the main branch', async () => {
    renderPage();
    await screen.findByText('Centro');

    const main = row('Principal');
    expect(within(main).queryByRole('button', { name: 'Desactivar' })).toBeNull();
    expect(within(main).getByRole('button', { name: 'Editar' })).toBeTruthy();
    expect(within(main).getByText(BRANCH_MAIN_NOTE)).toBeTruthy();
    expect(within(row('Centro')).getByRole('button', { name: 'Desactivar' })).toBeTruthy();
    expect(within(row('Vieja')).getByRole('button', { name: 'Reactivar' })).toBeTruthy();
  });

  it.each(['cashier', 'warehouse'] as const)(
    'shows the no-permission screen to a %s who types the URL',
    async (role) => {
      const fetchMock = vi.fn(() => Promise.resolve(jsonResponse({ branches: BRANCHES })));
      vi.stubGlobal('fetch', fetchMock);
      renderApp('/ajustes?vista=sucursales', {
        session: { status: 'authenticated', session: withRole(role) },
      });

      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('No tienes permiso');
      expect(screen.queryByRole('heading', { name: 'Sucursales' })).toBeNull();
      // The panel asks nothing: the API is what would refuse it anyway (S39).
      expect(fetchMock).not.toHaveBeenCalled();
      vi.unstubAllGlobals();
    },
  );

  it('lets an admin open the screen from Ajustes', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(jsonResponse({ branches: BRANCHES }))),
    );
    renderApp('/ajustes?vista=sucursales', {
      session: { status: 'authenticated', session: withRole('admin') },
    });

    expect(await screen.findByRole('heading', { name: 'Sucursales' })).toBeTruthy();
    expect(await screen.findByText('Centro')).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it('creates a branch with the contract payload and a blank contact as null', async () => {
    const createBranch = vi.fn(() =>
      Promise.resolve({ ok: true as const, data: { branch: NEW_BRANCH } }),
    );
    renderPage(createBranchesStub({ createBranch }));
    await screen.findByText('Centro');

    fireEvent.click(screen.getByRole('button', { name: 'Nueva sucursal' }));
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: ' Norte ' } });
    fireEvent.change(screen.getByLabelText('Dirección'), { target: { value: '   ' } });
    fireEvent.change(screen.getByLabelText('Teléfono'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear sucursal' }));

    expect(createBranch).toHaveBeenCalledWith({ name: 'Norte', address: null, phone: null });
    expect(await screen.findByText('Norte')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Sucursal creada.');
  });

  it('edits the name, the address and the phone of a branch', async () => {
    const updateBranch = vi.fn(() =>
      Promise.resolve({
        ok: true as const,
        data: {
          branch: {
            id: 'branch-2',
            name: 'Centro Histórico',
            address: 'Calle 5',
            phone: null,
            isActive: true,
            isMain: false,
          },
        },
      }),
    );
    renderPage(createBranchesStub({ updateBranch }));
    await screen.findByText('Centro');

    fireEvent.click(within(row('Centro')).getByRole('button', { name: 'Editar' }));
    expect((screen.getByLabelText('Nombre') as HTMLInputElement).value).toBe('Centro');
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Centro Histórico' } });
    fireEvent.change(screen.getByLabelText('Dirección'), { target: { value: 'Calle 5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    expect(updateBranch).toHaveBeenCalledWith('branch-2', {
      name: 'Centro Histórico',
      address: 'Calle 5',
      phone: null,
    });
    expect(await screen.findByText('Centro Histórico')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Sucursal actualizada.');
  });

  it('deactivates and reactivates a branch', async () => {
    const deactivateBranch = vi.fn(() =>
      Promise.resolve({
        ok: true as const,
        data: { branch: { ...BRANCHES[1]!, isActive: false } },
      }),
    );
    const reactivateBranch = vi.fn(() =>
      Promise.resolve({ ok: true as const, data: { branch: { ...BRANCHES[2]!, isActive: true } } }),
    );
    renderPage(createBranchesStub({ deactivateBranch, reactivateBranch }));
    await screen.findByText('Centro');

    fireEvent.click(within(row('Centro')).getByRole('button', { name: 'Desactivar' }));
    expect(deactivateBranch).toHaveBeenCalledWith('branch-2');
    expect(await screen.findByText('Sucursal desactivada.')).toBeTruthy();

    fireEvent.click(within(row('Vieja')).getByRole('button', { name: 'Reactivar' }));
    expect(reactivateBranch).toHaveBeenCalledWith('branch-3');
    expect(await screen.findByText('Sucursal reactivada.')).toBeTruthy();
  });

  it('shows a taken branch name next to the name field', async () => {
    const message = IDENTITY_ERROR_MESSAGES.branchNameTaken;
    const createBranch = vi.fn(() =>
      Promise.resolve(
        httpFailure(
          409,
          IDENTITY_ERROR_CODES.branchNameTaken,
          message,
          [message],
          [{ field: 'name', message }],
        ),
      ),
    );
    renderPage(createBranchesStub({ createBranch }));
    await screen.findByText('Centro');

    fireEvent.click(screen.getByRole('button', { name: 'Nueva sucursal' }));
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Centro' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear sucursal' }));

    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.getByLabelText('Nombre').getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById('branch-name-error')?.textContent).toBe(message);
  });

  it('places the taken branch name next to the field even when only the code arrives', async () => {
    const createBranch = vi.fn(() =>
      Promise.resolve(httpFailure(409, IDENTITY_ERROR_CODES.branchNameTaken)),
    );
    renderPage(createBranchesStub({ createBranch }));
    await screen.findByText('Centro');

    fireEvent.click(screen.getByRole('button', { name: 'Nueva sucursal' }));
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Centro' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear sucursal' }));

    const message = IDENTITY_ERROR_MESSAGES.branchNameTaken;
    expect(await screen.findByText(message)).toBeTruthy();
    expect(document.getElementById('branch-name-error')?.textContent).toBe(message);
    expect(screen.getByLabelText('Nombre').getAttribute('aria-invalid')).toBe('true');
  });

  it('validates the empty name next to the field without calling the API', async () => {
    const createBranch = vi.fn(() =>
      Promise.resolve({ ok: true as const, data: { branch: NEW_BRANCH } }),
    );
    renderPage(createBranchesStub({ createBranch }));
    await screen.findByText('Centro');

    fireEvent.click(screen.getByRole('button', { name: 'Nueva sucursal' }));
    fireEvent.click(screen.getByRole('button', { name: 'Crear sucursal' }));

    expect(screen.getByText(IDENTITY_VALIDATION_MESSAGES.branchNameRequired)).toBeTruthy();
    expect(createBranch).not.toHaveBeenCalled();
  });

  it('reports an unreachable API instead of an empty list, and retries', async () => {
    const listBranches = vi
      .fn<() => Promise<ApiResult<{ readonly branches: readonly BranchSummary[] }>>>()
      .mockResolvedValueOnce(unreachableFailure())
      .mockResolvedValue({ ok: true, data: { branches: BRANCHES } });
    renderPage(createBranchesStub({ listBranches }));

    expect(await screen.findByText(UNREACHABLE_MESSAGE)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));

    expect(await screen.findByText('Centro')).toBeTruthy();
  });

  it('returns to the login when the list answers 401', async () => {
    renderPage(
      createBranchesStub({
        listBranches: () => Promise.resolve(httpFailure(401, IDENTITY_ERROR_CODES.unauthenticated)),
      }),
    );

    expect(await screen.findByRole('heading', { level: 1, name: 'Iniciar sesión' })).toBeTruthy();
  });

  it('returns to the login when a branch action answers 401', async () => {
    renderPage(
      createBranchesStub({
        deactivateBranch: () =>
          Promise.resolve(httpFailure(401, IDENTITY_ERROR_CODES.unauthenticated)),
      }),
    );
    await screen.findByText('Centro');

    fireEvent.click(within(row('Centro')).getByRole('button', { name: 'Desactivar' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Iniciar sesión' })).toBeTruthy();
  });

  it('applies a form answer only to the panel that sent it', async () => {
    const pendingUpdate = deferred<ApiResult<{ readonly branch: BranchSummary }>>();
    renderPage(createBranchesStub({ updateBranch: () => pendingUpdate.promise }));
    await screen.findByText('Centro');

    fireEvent.click(within(row('Centro')).getByRole('button', { name: 'Editar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    fireEvent.click(screen.getByRole('button', { name: 'Nueva sucursal' }));
    expect(screen.getByRole('heading', { level: 2, name: 'Nueva sucursal' })).toBeTruthy();

    await act(async () => {
      pendingUpdate.resolve({
        ok: true,
        data: { branch: { ...BRANCHES[1]!, name: 'Centro Histórico' } },
      });
      await Promise.resolve();
    });

    // The answer belongs to the edit panel that sent it: the form opened later
    // stays as the person left it, and only the notice changes (S31).
    expect(screen.getByRole('heading', { level: 2, name: 'Nueva sucursal' })).toBeTruthy();
    expect((screen.getByLabelText('Nombre') as HTMLInputElement).value).toBe('');
    expect(screen.getByRole('status').textContent).toBe('Sucursal actualizada.');
  });

  it('keeps a late form error out of another panel', async () => {
    const pendingUpdate = deferred<ApiResult<{ readonly branch: BranchSummary }>>();
    renderPage(createBranchesStub({ updateBranch: () => pendingUpdate.promise }));
    await screen.findByText('Centro');

    fireEvent.click(within(row('Centro')).getByRole('button', { name: 'Editar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Nueva sucursal' }));

    const message = IDENTITY_VALIDATION_MESSAGES.branchNameTooLong;
    await act(async () => {
      pendingUpdate.resolve(
        httpFailure(
          400,
          IDENTITY_ERROR_CODES.validation,
          'La solicitud tiene datos inválidos.',
          [message],
          [{ field: 'name', message }],
        ),
      );
      await Promise.resolve();
    });

    // The rejected panel is gone: its message goes to the page, never next to
    // an input of the panel that is open now (S31).
    expect(screen.getByRole('alert').textContent).toBe(message);
    expect(screen.getByLabelText('Nombre').getAttribute('aria-invalid')).toBeNull();
    expect(screen.getByRole('heading', { level: 2, name: 'Nueva sucursal' })).toBeTruthy();
  });

  it('says a branch change may already be saved when no answer arrives', async () => {
    const createBranch = vi.fn(() => Promise.resolve(unreachableFailure()));
    renderPage(createBranchesStub({ createBranch }));
    await screen.findByText('Centro');

    fireEvent.click(screen.getByRole('button', { name: 'Nueva sucursal' }));
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Norte' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear sucursal' }));

    // S32: without an answer the panel never claims the branch was not saved.
    expect((await screen.findByRole('alert')).textContent).toBe(BRANCH_CHANGE_UNKNOWN_MESSAGE);
  });

  it('says a row action may already be applied when no answer arrives', async () => {
    renderPage(
      createBranchesStub({ deactivateBranch: () => Promise.resolve(unreachableFailure()) }),
    );
    await screen.findByText('Centro');

    fireEvent.click(within(row('Centro')).getByRole('button', { name: 'Desactivar' }));

    expect((await screen.findByRole('alert')).textContent).toBe(BRANCH_CHANGE_UNKNOWN_MESSAGE);
  });

  it('starts no second change while one is pending', async () => {
    const pendingDeactivation = deferred<ApiResult<{ readonly branch: BranchSummary }>>();
    const reactivateBranch = vi.fn(() =>
      Promise.resolve({ ok: true as const, data: { branch: { ...BRANCHES[2]!, isActive: true } } }),
    );
    const updateBranch = vi.fn(() =>
      Promise.resolve({ ok: true as const, data: { branch: BRANCHES[0]! } }),
    );
    renderPage(
      createBranchesStub({
        deactivateBranch: () => pendingDeactivation.promise,
        reactivateBranch,
        updateBranch,
      }),
    );
    await screen.findByText('Centro');

    fireEvent.click(within(row('Centro')).getByRole('button', { name: 'Desactivar' }));

    expect(
      within(row('Vieja')).getByRole('button', { name: 'Reactivar' }).hasAttribute('disabled'),
    ).toBe(true);
    fireEvent.click(within(row('Centro')).getByRole('button', { name: 'Editar' }));
    expect(screen.getByRole('button', { name: 'Guardar cambios' }).hasAttribute('disabled')).toBe(
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(updateBranch).not.toHaveBeenCalled();
    expect(reactivateBranch).not.toHaveBeenCalled();

    await act(async () => {
      pendingDeactivation.resolve({
        ok: true,
        data: { branch: { ...BRANCHES[1]!, isActive: false } },
      });
      await Promise.resolve();
    });

    expect((await screen.findByRole('status')).textContent).toBe('Sucursal desactivada.');
  });
});
