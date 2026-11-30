import { describe, expect, it } from 'vitest';
import { isForeignOrigin } from './origin-check';

/** S5, S25: only the explicit default port in `Host` is the implicit one. */
describe('CSRF origin check, default ports (S5, S25)', () => {
  it.each([
    ['app.local', 'http://app.local:443'],
    ['app.local', 'https://app.local:80'],
    ['app.local:80', 'http://app.local:443'],
    ['app.local:443', 'https://app.local:80'],
    ['127.0.0.1', 'http://127.0.0.1:443'],
    ['[::1]', 'http://[::1]:443'],
  ])('refuses another port of the same host (Host %s, Origin %s)', (host, origin) => {
    expect(isForeignOrigin({ method: 'POST', origin, host })).toBe(true);
  });

  it('keeps accepting the explicit 443 of Host behind TLS', () => {
    expect(
      isForeignOrigin({ method: 'POST', origin: 'https://app.local', host: 'app.local:443' }),
    ).toBe(false);
  });
});
