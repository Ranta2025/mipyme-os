import {
  BACKUP_STATUS_API_PATH,
  IDENTITY_ERROR_CODES,
  type BackupState,
  type BackupStatusResponse,
  type SessionResponse,
} from '@mipyme-os/contracts';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { ApiResult } from '../../../shared/api/api-result';
import type { BackupClient } from '../../../shared/api/identity-client';
import { SessionProvider } from '../../../shared/session/session-provider';
import {
  TEST_SESSION,
  httpFailure,
  unexpectedFailure,
  unreachableFailure,
} from '../../../test/identity-fixtures';
import { renderApp } from '../../../test/render-app';
import { RequireSession } from '../routing/require-session';
import { formatBackupInstant, formatBackupSize } from '../lib/backups';
import {
  BACKUP_FAILURE_REASONS,
  BACKUP_STATE_TITLES,
  BACKUP_WHAT_TO_CHECK,
  BACKUPS_LAST_SUCCESS_LABEL,
  BACKUPS_NEVER_LAST_SUCCESS,
  BACKUPS_RESTORE_NOTE,
  BACKUPS_UNKNOWN_LAST_SUCCESS,
  BACKUPS_WHAT_TO_CHECK_LABEL,
  UNEXPECTED_MESSAGE,
  UNREACHABLE_MESSAGE,
} from '../lib/copy';
import { RespaldosPage } from './respaldos-page';

const NEVER: BackupStatusResponse = {
  state: 'never',
  lastAttemptAt: '2026-12-05T03:00:00.000Z',
  lastSuccessAt: null,
  sizeBytes: null,
  failureCode: 'dir_not_writable',
};

const OK: BackupStatusResponse = {
  state: 'ok',
  lastAttemptAt: '2026-12-03T03:00:00.000Z',
  lastSuccessAt: '2026-12-03T03:00:00.000Z',
  sizeBytes: 15_728_640,
  failureCode: null,
};

const STALE: BackupStatusResponse = {
  state: 'stale',
  lastAttemptAt: '2026-12-05T03:00:00.000Z',
  lastSuccessAt: '2026-12-01T03:00:00.000Z',
  sizeBytes: 1_048_576,
  failureCode: null,
};

const FAILED: BackupStatusResponse = {
  state: 'failed',
  lastAttemptAt: '2026-12-05T03:00:00.000Z',
  lastSuccessAt: '2026-12-03T03:00:00.000Z',
  sizeBytes: 2_097_152,
  failureCode: 'database_unreachable',
};

const UNKNOWN: BackupStatusResponse = {
  state: 'unknown',
  lastAttemptAt: null,
  lastSuccessAt: null,
  sizeBytes: null,
  failureCode: null,
};

const SAMPLES: Readonly<Record<BackupState, BackupStatusResponse>> = {
  never: NEVER,
  ok: OK,
  stale: STALE,
  failed: FAILED,
  unknown: UNKNOWN,
};

function withRole(role: SessionResponse['user']['role']): SessionResponse {
  return { ...TEST_SESSION, user: { ...TEST_SESSION.user, role } };
}

function createBackupStub(overrides: Partial<BackupClient> = {}): BackupClient {
  return {
    getBackupStatus: () => Promise.resolve({ ok: true, data: OK }),
    ...overrides,
  };
}

function renderPage(
  client: BackupClient = createBackupStub(),
  session: SessionResponse = TEST_SESSION,
): void {
  render(
    <SessionProvider initialState={{ status: 'authenticated', session }}>
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route element={<RequireSession />}>
            <Route index element={<RespaldosPage client={client} />} />
          </Route>
          <Route path="/iniciar-sesion" element={<h1>Iniciar sesión</h1>} />
        </Routes>
      </MemoryRouter>
    </SessionProvider>,
  );
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

/** The card that carries the state, so a check reads only what belongs to it. */
async function stateCard(): Promise<HTMLElement> {
  const card = (await screen.findByRole('article')).closest('article');
  if (card === null) {
    throw new Error('falta la tarjeta del estado de los respaldos');
  }
  return card;
}

describe('RespaldosPage (S52)', () => {
  it.each(Object.keys(SAMPLES) as BackupState[])(
    'shows the %s state with its own title in plain Spanish',
    async (state) => {
      renderPage(
        createBackupStub({
          getBackupStatus: () => Promise.resolve({ ok: true, data: SAMPLES[state] }),
        }),
      );

      expect(await screen.findByRole('heading', { level: 1, name: 'Respaldos' })).toBeTruthy();
      expect(
        screen.getByRole('heading', { level: 2, name: BACKUP_STATE_TITLES[state] }),
      ).toBeTruthy();
    },
  );

  it('shows the last successful backup in the browser time zone and its size', async () => {
    renderPage(
      createBackupStub({ getBackupStatus: () => Promise.resolve({ ok: true, data: OK }) }),
    );
    const card = await stateCard();

    expect(within(card).getByText(BACKUPS_LAST_SUCCESS_LABEL)).toBeTruthy();
    const time = card.querySelector('time');
    expect(time?.getAttribute('datetime')).toBe(OK.lastSuccessAt);
    expect(time?.textContent).toBe(formatBackupInstant(OK.lastSuccessAt ?? ''));
    expect(within(card).getByText(formatBackupSize(OK.sizeBytes ?? 0))).toBeTruthy();
    // A healthy state needs no checklist and never offers to restore.
    expect(within(card).queryByText(BACKUPS_WHAT_TO_CHECK_LABEL)).toBeNull();
    expect(screen.queryByRole('button', { name: /restaur/i })).toBeNull();
    expect(within(card).getByText(BACKUPS_RESTORE_NOTE)).toBeTruthy();
  });

  it('still shows the last valid backup when the last attempt failed', async () => {
    renderPage(
      createBackupStub({ getBackupStatus: () => Promise.resolve({ ok: true, data: FAILED }) }),
    );
    const card = await stateCard();

    expect(within(card).getByText(BACKUP_FAILURE_REASONS.database_unreachable)).toBeTruthy();
    // A failed attempt never changes the last success (S48): the panel keeps
    // reporting the file that really exists.
    expect(card.querySelector('time')?.getAttribute('datetime')).toBe(FAILED.lastSuccessAt);
    expect(within(card).getByText(formatBackupSize(FAILED.sizeBytes ?? 0))).toBeTruthy();
  });

  it('says there is no copy yet before the first successful backup', async () => {
    renderPage(
      createBackupStub({ getBackupStatus: () => Promise.resolve({ ok: true, data: NEVER }) }),
    );
    const card = await stateCard();

    expect(within(card).getByText(BACKUPS_NEVER_LAST_SUCCESS)).toBeTruthy();
    expect(within(card).getByText(BACKUP_FAILURE_REASONS.dir_not_writable)).toBeTruthy();
  });

  it('does not invent a state when the status cannot be read', async () => {
    renderPage(
      createBackupStub({ getBackupStatus: () => Promise.resolve({ ok: true, data: UNKNOWN }) }),
    );
    const card = await stateCard();

    expect(within(card).getByText(BACKUPS_UNKNOWN_LAST_SUCCESS)).toBeTruthy();
    expect(within(card).queryByText(BACKUPS_NEVER_LAST_SUCCESS)).toBeNull();
    expect(within(card).getByText(BACKUP_WHAT_TO_CHECK.unknown)).toBeTruthy();
    expect(within(card).queryByText(BACKUPS_LAST_SUCCESS_LABEL)).toBeTruthy();
  });

  it.each(['never', 'stale', 'failed', 'unknown'] as const)(
    'says what to check in the %s state without jargon',
    async (state) => {
      renderPage(
        createBackupStub({
          getBackupStatus: () => Promise.resolve({ ok: true, data: SAMPLES[state] }),
        }),
      );
      const card = await stateCard();

      expect(within(card).getByText(BACKUPS_WHAT_TO_CHECK_LABEL)).toBeTruthy();
      expect(within(card).getByText(BACKUP_WHAT_TO_CHECK[state])).toBeTruthy();
      // The owner reads the folder, the disk and the service, never a file
      // name, a dump format or a stack trace (S52).
      const text = card.textContent ?? '';
      expect(text).not.toMatch(/docker|contenedor|status\.json|pg_dump|sha256|\.dump\b|JSON/i);
    },
  );

  it('shows the message of a 403 instead of a state', async () => {
    renderPage(
      createBackupStub({
        getBackupStatus: () =>
          Promise.resolve(httpFailure(403, 'FORBIDDEN', 'Tu rol no puede abrir esta pantalla.')),
      }),
    );

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Tu rol no puede abrir esta pantalla.');
    expect(screen.queryByRole('article')).toBeNull();
  });

  it('returns to the login when the status answers 401', async () => {
    renderPage(
      createBackupStub({
        getBackupStatus: () =>
          Promise.resolve(httpFailure(401, IDENTITY_ERROR_CODES.unauthenticated)),
      }),
    );

    expect(await screen.findByRole('heading', { level: 1, name: 'Iniciar sesión' })).toBeTruthy();
  });

  it('reports an unreachable API instead of a wrong state, and retries', async () => {
    const getBackupStatus = vi
      .fn<() => Promise<ApiResult<BackupStatusResponse>>>()
      .mockResolvedValueOnce(unreachableFailure())
      .mockResolvedValue({ ok: true, data: OK });
    renderPage(createBackupStub({ getBackupStatus }));

    expect(await screen.findByText(UNREACHABLE_MESSAGE)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));

    expect(
      await screen.findByRole('heading', { level: 2, name: BACKUP_STATE_TITLES.ok }),
    ).toBeTruthy();
    expect(getBackupStatus).toHaveBeenCalledTimes(2);
  });

  it('reports an unreadable answer as unexpected, not as an unreachable API (S26)', async () => {
    renderPage(createBackupStub({ getBackupStatus: () => Promise.resolve(unexpectedFailure()) }));

    expect(await screen.findByText(UNEXPECTED_MESSAGE)).toBeTruthy();
    expect(screen.queryByText(UNREACHABLE_MESSAGE)).toBeNull();
  });

  it.each(['cashier', 'warehouse'] as const)(
    'shows the no-permission screen to a %s who types the URL',
    (role) => {
      const fetchMock = vi.fn((_input: unknown) => Promise.resolve(jsonResponse(OK)));
      vi.stubGlobal('fetch', fetchMock);
      renderApp('/ajustes?vista=respaldos', {
        session: { status: 'authenticated', session: withRole(role) },
      });

      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('No tienes permiso');
      expect(fetchMock).not.toHaveBeenCalled();
      vi.unstubAllGlobals();
    },
  );

  it.each(['owner', 'admin'] as const)('lets the %s open the status from Ajustes', async (role) => {
    const fetchMock = vi.fn((_input: unknown) => Promise.resolve(jsonResponse(OK)));
    vi.stubGlobal('fetch', fetchMock);
    renderApp('/ajustes?vista=respaldos', {
      session: { status: 'authenticated', session: withRole(role) },
    });

    expect(await screen.findByRole('heading', { level: 1, name: 'Respaldos' })).toBeTruthy();
    expect(
      await screen.findByRole('heading', { level: 2, name: BACKUP_STATE_TITLES.ok }),
    ).toBeTruthy();
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toContain(BACKUP_STATUS_API_PATH);
    vi.unstubAllGlobals();
  });

  it('keeps 44 px targets and phone and theme hooks', async () => {
    renderPage(createBackupStub({ getBackupStatus: () => Promise.resolve(unreachableFailure()) }));

    const back = await screen.findByRole('link', { name: '← Ajustes' });
    expect((back.getAttribute('class') ?? '').split(/\s+/)).toContain('min-h-touch');
    const retry = await screen.findByRole('button', { name: 'Reintentar' });
    expect((retry.getAttribute('class') ?? '').split(/\s+/)).toContain('min-h-touch');
  });

  it('lay a single column on a phone and follow the theme tokens', async () => {
    renderPage(
      createBackupStub({ getBackupStatus: () => Promise.resolve({ ok: true, data: OK }) }),
    );
    const card = await stateCard();

    // One column below `sm`, and the design tokens that the `.dark` class flips
    // instead of fixed colors: that is what makes it readable at 360 px and in
    // both themes (S52).
    const list = card.querySelector('dl');
    expect((list?.getAttribute('class') ?? '').split(/\s+/)).toContain('sm:grid-cols-2');
    expect((card.getAttribute('class') ?? '').split(/\s+/)).toContain('bg-card');
    expect((card.getAttribute('class') ?? '').split(/\s+/)).toContain('border-border');
    expect(card.getAttribute('class')).not.toMatch(/bg-white|text-black/);
  });
});
