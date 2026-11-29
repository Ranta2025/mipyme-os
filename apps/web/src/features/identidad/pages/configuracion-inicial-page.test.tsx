import {
  IDENTITY_ERROR_CODES,
  IDENTITY_ERROR_MESSAGES,
  type SetupRequest,
} from '@mipyme-os/contracts';
import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { UNREACHABLE_MESSAGE } from '../lib/copy';
import { IDENTITY_ROUTES } from '../lib/routes';
import { SETUP_FIELD_MESSAGES } from '../lib/validation';
import {
  ANONYMOUS_SETUP_STATE,
  TEST_SESSION,
  createIdentityStub,
  httpFailure,
  unreachableFailure,
} from '../../../test/identity-fixtures';
import { renderApp } from '../../../test/render-app';
import type { IdentityClient } from '../../../shared/api/identity-client';

function renderSetup(identity: IdentityClient = createIdentityStub()): void {
  renderApp(IDENTITY_ROUTES.setup, { identity, session: ANONYMOUS_SETUP_STATE });
}

const SETUP_VALUES: SetupRequest = {
  businessName: 'Bodega La Esquina',
  ownerFullName: 'Ana Pérez',
  username: 'ana',
  password: 'secreta',
};

function fill(values: SetupRequest): void {
  fireEvent.change(screen.getByLabelText('Nombre de la empresa'), {
    target: { value: values.businessName },
  });
  fireEvent.change(screen.getByLabelText('Nombre completo del propietario'), {
    target: { value: values.ownerFullName },
  });
  fireEvent.change(screen.getByLabelText('Nombre de usuario'), {
    target: { value: values.username },
  });
  fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: values.password } });
}

function submit(): void {
  fireEvent.click(screen.getByRole('button', { name: 'Configurar empresa' }));
}

function alertText(): string {
  return screen.getByRole('alert').textContent ?? '';
}

describe('ConfiguracionInicialPage', () => {
  it('asks for the business and its owner before anything else', () => {
    renderSetup();

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Configuración inicial');
    for (const label of [
      'Nombre de la empresa',
      'Nombre completo del propietario',
      'Nombre de usuario',
      'Contraseña',
    ]) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
    expect(screen.getByRole('button', { name: 'Configurar empresa' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Menú principal' })).toBeNull();
  });

  it('reports every empty field next to its input without calling the API', () => {
    const setup = vi.fn(() => Promise.resolve({ ok: true as const, data: TEST_SESSION }));
    renderSetup(createIdentityStub({ setup }));

    submit();

    for (const [label, id, message] of [
      ['Nombre de la empresa', 'setup-business-name', SETUP_FIELD_MESSAGES.businessName],
      [
        'Nombre completo del propietario',
        'setup-owner-full-name',
        SETUP_FIELD_MESSAGES.ownerFullName,
      ],
      ['Nombre de usuario', 'setup-username', SETUP_FIELD_MESSAGES.username],
      ['Contraseña', 'setup-password', SETUP_FIELD_MESSAGES.password],
    ] as const) {
      const input = screen.getByLabelText(label);
      expect(input.getAttribute('aria-invalid')).toBe('true');
      expect(input.getAttribute('aria-describedby')).toBe(`${id}-error`);
      expect(document.getElementById(`${id}-error`)?.textContent).toBe(message);
    }
    expect(setup).not.toHaveBeenCalled();
  });

  it('creates the business and signs the owner in with trimmed values', async () => {
    const setup = vi.fn(() => Promise.resolve({ ok: true as const, data: TEST_SESSION }));
    renderSetup(createIdentityStub({ setup }));

    fill({
      businessName: '  Bodega La Esquina ',
      ownerFullName: ' Ana Pérez ',
      username: ' ana ',
      password: 'secreta',
    });
    submit();

    expect((await screen.findByRole('heading', { level: 1, name: 'Inicio' })).textContent).toBe(
      'Inicio',
    );
    expect(setup).toHaveBeenCalledWith(SETUP_VALUES);
  });

  it('sends a completed setup to the login screen with the contract message', async () => {
    const setup = vi.fn(() =>
      Promise.resolve(
        httpFailure(
          409,
          IDENTITY_ERROR_CODES.setupAlreadyCompleted,
          IDENTITY_ERROR_MESSAGES.setupAlreadyCompleted,
        ),
      ),
    );
    renderSetup(createIdentityStub({ setup }));

    fill(SETUP_VALUES);
    submit();

    expect(
      (await screen.findByRole('heading', { level: 1, name: 'Iniciar sesión' })).textContent,
    ).toBe('Iniciar sesión');
    expect(screen.getByRole('status').textContent).toBe(
      IDENTITY_ERROR_MESSAGES.setupAlreadyCompleted,
    );
  });

  it('reports the unreachable API instead of blaming the data', async () => {
    const setup = vi.fn(() => Promise.resolve(unreachableFailure()));
    renderSetup(createIdentityStub({ setup }));

    fill(SETUP_VALUES);
    submit();

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(alertText()).toBe(UNREACHABLE_MESSAGE);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Configuración inicial');
  });

  it('shows the API message and its details when the payload is rejected', async () => {
    const setup = vi.fn(() =>
      Promise.resolve(
        httpFailure(400, 'BAD_REQUEST', 'La solicitud tiene datos inválidos.', [
          'password: demasiado corta',
        ]),
      ),
    );
    renderSetup(createIdentityStub({ setup }));

    fill(SETUP_VALUES);
    submit();

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(alertText()).toContain('La solicitud tiene datos inválidos.');
    expect(alertText()).toContain('password: demasiado corta');
  });

  it('keeps 44 px targets and a phone-width layout', () => {
    renderSetup();

    for (const control of [
      screen.getByLabelText('Nombre de la empresa'),
      screen.getByLabelText('Nombre completo del propietario'),
      screen.getByLabelText('Nombre de usuario'),
      screen.getByLabelText('Contraseña'),
      screen.getByRole('button', { name: 'Configurar empresa' }),
    ]) {
      expect((control.getAttribute('class') ?? '').split(/\s+/)).toContain('min-h-touch');
    }
    expect(screen.getByLabelText('Nombre de usuario').getAttribute('class')).toContain('w-full');
  });
});
