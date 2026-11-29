import { IDENTITY_PATHS } from '@mipyme-os/contracts';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TEST_SESSION } from '../test/identity-fixtures';
import { App } from './App';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') {
    return input;
  }
  return input instanceof URL ? input.href : input.url;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('App', () => {
  it('boots the shell with the Inicio page and the main navigation', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = requestUrl(input);
        if (url === IDENTITY_PATHS.session) {
          return Promise.resolve(jsonResponse(TEST_SESSION));
        }
        return Promise.resolve(jsonResponse({ status: 'ok' }));
      }),
    );

    render(<App />);

    const heading = await screen.findByRole('heading', { level: 1, name: 'Inicio' });
    expect(heading.textContent).toBe('Inicio');
    expect(screen.getByRole('navigation', { name: 'Menú principal' })).toBeTruthy();
  });
});
