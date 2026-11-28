import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from './App';

describe('App', () => {
  it('shows the Spanish placeholder of the app being built', () => {
    render(<App />);

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('MiPyME OS');
    expect(screen.getByText(/en construcci[oó]n/i)).toBeTruthy();
  });
});
