import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('App', () => {
  it('boots the shell with the Inicio page and the main navigation', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(JSON.stringify({ status: 'ok' }), { status: 200 }))),
    );

    render(<App />);

    const heading = await screen.findByRole('heading', { level: 1 });
    expect(heading.textContent).toBe('Inicio');
    expect(screen.getByRole('navigation', { name: 'Menú principal' })).toBeTruthy();
  });
});
