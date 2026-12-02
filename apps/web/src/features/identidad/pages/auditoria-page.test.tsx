import {
  IDENTITY_ERROR_CODES,
  type AuditEvent,
  type AuditListQuery,
  type AuditListResponse,
  type AuditLogEntry,
  type SessionResponse,
  type UserSummary,
} from '@mipyme-os/contracts';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiResult } from '../../../shared/api/api-result';
import type { AuditClient, UserManagementClient } from '../../../shared/api/identity-client';
import { SessionProvider } from '../../../shared/session/session-provider';
import { TEST_SESSION, httpFailure, unreachableFailure } from '../../../test/identity-fixtures';
import { renderApp } from '../../../test/render-app';
import { RequireSession } from '../routing/require-session';
import { formatAuditInstant } from '../lib/audit';
import {
  AUDIT_EMPTY_MESSAGE,
  AUDIT_EMPTY_NO_FILTERS_MESSAGE,
  AUDIT_HIDDEN_EVENTS_NOTE,
  UNREACHABLE_MESSAGE,
} from '../lib/copy';
import { AuditoriaPage } from './auditoria-page';

const ANA = { name: 'Ana Pérez', username: 'ana' } as const;
const BETO = { name: 'Beto Ruiz', username: 'beto' } as const;

const BRANCH_ROW: AuditLogEntry = {
  event: 'branch_created',
  occurredAt: '2026-12-02T03:30:00.000Z',
  actor: ANA,
  targetUser: null,
  oldRole: null,
  newRole: null,
  branch: { id: 'branch-1', name: 'Principal' },
  attemptedUsername: null,
  address: '10.0.0.5',
};

const ROLE_ROW: AuditLogEntry = {
  event: 'user_role_changed',
  occurredAt: '2026-12-01T18:05:00.000Z',
  actor: ANA,
  targetUser: BETO,
  oldRole: 'cashier',
  newRole: 'admin',
  branch: null,
  attemptedUsername: null,
  address: '10.0.0.5',
};

const FAILED_LOGIN_ROW: AuditLogEntry = {
  event: 'login_failed',
  occurredAt: '2026-11-30T09:00:00.000Z',
  actor: null,
  targetUser: null,
  oldRole: null,
  newRole: null,
  branch: null,
  attemptedUsername: 'maria',
  address: '192.168.1.20',
};

const SETUP_ROW: AuditLogEntry = {
  event: 'setup',
  occurredAt: '2026-11-29T12:00:00.000Z',
  actor: ANA,
  targetUser: null,
  oldRole: null,
  newRole: null,
  branch: null,
  attemptedUsername: null,
  address: null,
};

const ENTRIES: readonly AuditLogEntry[] = [BRANCH_ROW, ROLE_ROW, FAILED_LOGIN_ROW, SETUP_ROW];

const USERS: readonly UserSummary[] = [
  { id: 'user-1', fullName: 'Ana Pérez', username: 'ana', role: 'owner', isActive: true },
  { id: 'user-2', fullName: 'Beto Ruiz', username: 'beto', role: 'admin', isActive: true },
];

function withRole(role: SessionResponse['user']['role']): SessionResponse {
  return { ...TEST_SESSION, user: { ...TEST_SESSION.user, role } };
}

function createAuditStub(overrides: Partial<AuditClient> = {}): AuditClient {
  return {
    listAudit: () => Promise.resolve({ ok: true, data: { entries: ENTRIES, nextCursor: null } }),
    ...overrides,
  };
}

function createUsersStub(overrides: Partial<UserManagementClient> = {}): UserManagementClient {
  return {
    listUsers: () => Promise.resolve({ ok: true, data: { users: USERS } }),
    createUser: () => Promise.reject(new Error('no se usa en esta pantalla')),
    updateUser: () => Promise.reject(new Error('no se usa en esta pantalla')),
    deactivateUser: () => Promise.reject(new Error('no se usa en esta pantalla')),
    reactivateUser: () => Promise.reject(new Error('no se usa en esta pantalla')),
    resetUserPassword: () => Promise.reject(new Error('no se usa en esta pantalla')),
    changeOwnPassword: () => Promise.reject(new Error('no se usa en esta pantalla')),
    ...overrides,
  };
}

function renderPage(
  client: AuditClient = createAuditStub(),
  usersClient: UserManagementClient = createUsersStub(),
  session: SessionResponse = TEST_SESSION,
): void {
  render(
    <SessionProvider initialState={{ status: 'authenticated', session }}>
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route element={<RequireSession />}>
            <Route index element={<AuditoriaPage client={client} usersClient={usersClient} />} />
          </Route>
          <Route path="/iniciar-sesion" element={<h1>Iniciar sesión</h1>} />
        </Routes>
      </MemoryRouter>
    </SessionProvider>,
  );
}

/** The card of one row: an `article` with the Spanish event label as its heading. */
function card(label: string): HTMLElement {
  const found = screen
    .getAllByRole('heading', { level: 3, name: label })
    .map((heading) => heading.closest('article'))
    .find((element): element is HTMLElement => element !== null);
  if (found === undefined) {
    throw new Error(`falta la tarjeta de ${label}`);
  }
  return found;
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

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AuditoriaPage (S42)', () => {
  it('shows the trail in Spanish: event, who, about whom or which branch, when and address', async () => {
    renderPage();

    // A branch event names the branch, and the instant is the browser's.
    const branchCard = await screen.findByRole('heading', { level: 3, name: 'Sucursal creada' });
    const branchArticle = card('Sucursal creada');
    expect(within(branchArticle).getByText('Ana Pérez (ana)')).toBeTruthy();
    expect(within(branchArticle).getByText('Sucursal Principal')).toBeTruthy();
    expect(within(branchArticle).getByText('10.0.0.5')).toBeTruthy();
    const time = branchArticle.querySelector('time');
    expect(time?.getAttribute('datetime')).toBe(BRANCH_ROW.occurredAt);
    expect(time?.textContent).toBe(formatAuditInstant(BRANCH_ROW.occurredAt));
    expect(branchCard).toBeTruthy();

    // A role change names the user and both roles.
    const roleCard = card('Rol cambiado');
    expect(within(roleCard).getByText('Beto Ruiz (beto)')).toBeTruthy();
    expect(within(roleCard).getByText('Cajero → Administrador')).toBeTruthy();

    // A failed login of an unknown user says nobody was signed in and which
    // username the attempt used (S40).
    const failedCard = card('Ingreso fallido');
    expect(within(failedCard).getByText('Sin sesión')).toBeTruthy();
    expect(within(failedCard).getByText('Usuario maria')).toBeTruthy();
    expect(within(failedCard).getByText('192.168.1.20')).toBeTruthy();
  });

  it('renders each row as a card with its own labels, which is the phone layout', async () => {
    renderPage();
    await screen.findByRole('heading', { level: 3, name: 'Sucursal creada' });

    // jsdom does not compute layout: what makes a row readable at phone width
    // is the card itself, one per entry, with a labelled datum each (S42).
    expect(screen.getAllByRole('article')).toHaveLength(ENTRIES.length);
    const labelled = card('Sucursal creada');
    for (const label of ['Quién', 'Sobre', 'Cuándo', 'Dirección']) {
      expect(within(labelled).getByText(label)).toBeTruthy();
    }
    expect(screen.getAllByRole('listitem').length).toBeGreaterThanOrEqual(ENTRIES.length);
  });

  it('shows an empty state with and without filters', async () => {
    const listAudit = vi
      .fn<(query?: AuditListQuery) => Promise<ApiResult<AuditListResponse>>>()
      .mockResolvedValue({ ok: true, data: { entries: [], nextCursor: null } });
    renderPage(createAuditStub({ listAudit }));

    expect(await screen.findByText(AUDIT_EMPTY_NO_FILTERS_MESSAGE)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-12-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar filtros' }));

    expect(await screen.findByText(AUDIT_EMPTY_MESSAGE)).toBeTruthy();
  });

  it('loads the next page with the opaque cursor and appends it', async () => {
    const SECOND_ROW: AuditLogEntry = {
      ...SETUP_ROW,
      event: 'logout',
      occurredAt: '2026-11-28T12:00:00.000Z',
    };
    const listAudit = vi.fn<(query?: AuditListQuery) => Promise<ApiResult<AuditListResponse>>>(
      (query = {}) =>
        Promise.resolve<ApiResult<AuditListResponse>>({
          ok: true,
          data:
            query.cursor === undefined
              ? { entries: [BRANCH_ROW], nextCursor: 'cursor-1' }
              : { entries: [SECOND_ROW], nextCursor: null },
        }),
    );
    renderPage(createAuditStub({ listAudit }));
    await screen.findByRole('heading', { level: 3, name: 'Sucursal creada' });

    fireEvent.click(screen.getByRole('button', { name: 'Cargar más' }));

    expect(await screen.findByRole('heading', { level: 3, name: 'Cierre de sesión' })).toBeTruthy();
    expect(listAudit.mock.calls.map((call) => call[0]?.cursor)).toEqual([undefined, 'cursor-1']);
    expect(screen.getByRole('heading', { level: 3, name: 'Sucursal creada' })).toBeTruthy();
    // Nothing more to load, so the action goes away.
    expect(screen.queryByRole('button', { name: 'Cargar más' })).toBeNull();
  });

  it('sends the filters of S40 and keeps the hidden event out by default', async () => {
    const listAudit = vi
      .fn<(query?: AuditListQuery) => Promise<ApiResult<AuditListResponse>>>()
      .mockResolvedValue({ ok: true, data: { entries: [], nextCursor: null } });
    renderPage(createAuditStub({ listAudit }));
    await screen.findByText(AUDIT_EMPTY_NO_FILTERS_MESSAGE);

    // An untouched form sends no query at all: the API hides `attempt_throttled` (S41).
    expect(listAudit.mock.calls[0]?.[0]).toEqual({});
    expect(screen.getByText(AUDIT_HIDDEN_EVENTS_NOTE)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-12-01' } });
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-12-05' } });
    fireEvent.click(screen.getByLabelText('Ingreso fallido'));
    fireEvent.change(screen.getByLabelText('Usuario'), { target: { value: 'user-2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar filtros' }));

    expect(listAudit.mock.calls[1]?.[0]).toEqual({
      from: new Date(2026, 11, 1, 0, 0, 0, 0).toISOString(),
      to: new Date(2026, 11, 5, 23, 59, 59, 999).toISOString(),
      events: ['login_failed'],
      userId: 'user-2',
    });
  });

  it('shows the throttled attempts only when that event type is asked for', async () => {
    const listAudit = vi
      .fn<(query?: AuditListQuery) => Promise<ApiResult<AuditListResponse>>>()
      .mockResolvedValue({
        ok: true,
        data: { entries: [{ ...SETUP_ROW, event: 'attempt_throttled' }], nextCursor: null },
      });
    renderPage(createAuditStub({ listAudit }));
    await screen.findByRole('heading', { level: 3, name: 'Intento rechazado por el freno' });

    fireEvent.click(screen.getByLabelText('Intento rechazado por el freno'));
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar filtros' }));

    expect((listAudit.mock.calls[1]?.[0] as AuditListQuery).events).toEqual<AuditEvent[]>([
      'attempt_throttled',
    ]);
    expect(
      await screen.findByRole('heading', { level: 3, name: 'Intento rechazado por el freno' }),
    ).toBeTruthy();
  });

  it('clears the filters and asks for the default list again', async () => {
    const listAudit = vi
      .fn<(query?: AuditListQuery) => Promise<ApiResult<AuditListResponse>>>()
      .mockResolvedValue({ ok: true, data: { entries: [], nextCursor: null } });
    renderPage(createAuditStub({ listAudit }));
    await screen.findByText(AUDIT_EMPTY_NO_FILTERS_MESSAGE);

    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-12-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar filtros' }));
    expect(listAudit).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: 'Limpiar filtros' }));

    expect(listAudit.mock.calls[2]?.[0]).toEqual({});
    expect((screen.getByLabelText('Desde') as HTMLInputElement).value).toBe('');
  });

  it('reports an unreachable API instead of an empty trail, and retries', async () => {
    const listAudit = vi
      .fn<(query?: AuditListQuery) => Promise<ApiResult<AuditListResponse>>>()
      .mockResolvedValueOnce(unreachableFailure())
      .mockResolvedValue({ ok: true, data: { entries: ENTRIES, nextCursor: null } });
    renderPage(createAuditStub({ listAudit }));

    expect(await screen.findByText(UNREACHABLE_MESSAGE)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));

    expect(await screen.findByRole('heading', { level: 3, name: 'Sucursal creada' })).toBeTruthy();
  });

  it('returns to the login when the trail answers 401', async () => {
    renderPage(
      createAuditStub({
        listAudit: () => Promise.resolve(httpFailure(401, IDENTITY_ERROR_CODES.unauthenticated)),
      }),
    );

    expect(await screen.findByRole('heading', { level: 1, name: 'Iniciar sesión' })).toBeTruthy();
  });

  it('does not append a late page of a filter set the person already left', async () => {
    const pendingPage = deferred<ApiResult<AuditListResponse>>();
    const listAudit = vi.fn<(query?: AuditListQuery) => Promise<ApiResult<AuditListResponse>>>(
      (query = {}) => {
        if (query.cursor !== undefined) {
          return pendingPage.promise;
        }
        if (query.userId !== undefined) {
          return Promise.resolve<ApiResult<AuditListResponse>>({
            ok: true,
            data: { entries: [{ ...SETUP_ROW, event: 'login_succeeded' }], nextCursor: null },
          });
        }
        return Promise.resolve<ApiResult<AuditListResponse>>({
          ok: true,
          data: { entries: [BRANCH_ROW], nextCursor: 'cursor-1' },
        });
      },
    );
    renderPage(createAuditStub({ listAudit }));
    await screen.findByRole('heading', { level: 3, name: 'Sucursal creada' });

    fireEvent.click(screen.getByRole('button', { name: 'Cargar más' }));
    fireEvent.change(screen.getByLabelText('Usuario'), { target: { value: 'user-2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar filtros' }));
    expect(await screen.findByRole('heading', { level: 3, name: 'Ingreso correcto' })).toBeTruthy();

    await act(async () => {
      pendingPage.resolve({
        ok: true,
        data: { entries: [{ ...SETUP_ROW, event: 'logout' }], nextCursor: 'cursor-2' },
      });
      await Promise.resolve();
    });

    // The late page belonged to the list before the filters changed: it never
    // mixes into the rows of the filter the person is reading now (S31).
    expect(screen.queryByRole('heading', { level: 3, name: 'Cierre de sesión' })).toBeNull();
    expect(screen.getByRole('heading', { level: 3, name: 'Ingreso correcto' })).toBeTruthy();
  });

  it.each(['admin', 'cashier', 'warehouse'] as const)(
    'shows the no-permission screen to a %s who types the URL',
    (role) => {
      const fetchMock = vi.fn(() =>
        Promise.resolve(jsonResponse({ entries: ENTRIES, nextCursor: null })),
      );
      vi.stubGlobal('fetch', fetchMock);
      renderApp('/ajustes?vista=auditoria', {
        session: { status: 'authenticated', session: withRole(role) },
      });

      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('No tienes permiso');
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('lets the owner open the trail from Ajustes', async () => {
    const fetchMock = vi.fn((input: unknown) => {
      const url = String(input);
      if (url === '/api/v1/users') {
        return Promise.resolve(jsonResponse({ users: USERS }));
      }
      return Promise.resolve(jsonResponse({ entries: ENTRIES, nextCursor: null }));
    });
    vi.stubGlobal('fetch', fetchMock);
    renderApp('/ajustes?vista=auditoria', {
      session: { status: 'authenticated', session: withRole('owner') },
    });

    expect(await screen.findByRole('heading', { level: 1, name: 'Auditoría' })).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 3, name: 'Sucursal creada' })).toBeTruthy();
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toContain('/api/v1/audit');
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toContain('/api/v1/users');
  });
});
