import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { UNREACHABLE_MESSAGE } from '../lib/copy';
import { IDENTITY_ROUTES } from '../lib/routes';
import {
  ANONYMOUS_SETUP_STATE,
  createIdentityStub,
  httpFailure,
} from '../../../test/identity-fixtures';
import { renderApp } from '../../../test/render-app';
import { createIdentityClient } from '../../../shared/api/identity-client';

describe('S8 verifier probes', () => {
  it('shows a server field error next to its field', async () => {
    const message = 'La contraseña debe tener al menos 8 caracteres.';
    const identity = createIdentityStub({
      setup: vi.fn(() =>
        Promise.resolve(
          httpFailure(400, 'VALIDATION_ERROR', 'La solicitud tiene datos inválidos.', [message]),
        ),
      ),
    });
    renderApp(IDENTITY_ROUTES.setup, { identity, session: ANONYMOUS_SETUP_STATE });
    for (const [label, value] of [
      ['Nombre de la empresa', 'Bodega'],
      ['Nombre completo del propietario', 'Ana'],
      ['Nombre de usuario', 'ana'],
      ['Contraseña', 'abc'],
    ] as const) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    }
    fireEvent.click(screen.getByRole('button', { name: 'Configurar empresa' }));
    await screen.findByText(message);
    expect(screen.getByLabelText('Contraseña').getAttribute('aria-invalid')).toBe('true');
  });

  it.each([502, 503, 504])('treats a proxy %i without envelope as unreachable', async (status) => {
    const client = createIdentityClient({
      fetchImpl: () => Promise.resolve(new Response('<html>Bad Gateway</html>', { status })),
    });
    const result = await client.login({ username: 'ana', password: 'x' });
    expect(result.ok ? 'ok' : result.failure.kind).toBe('unreachable');
    expect(UNREACHABLE_MESSAGE).toContain('No se pudo conectar');
  });
});
