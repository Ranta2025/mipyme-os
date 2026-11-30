import { IDENTITY_PATHS } from '@mipyme-os/contracts';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AppRoutes } from '../../../app/app-routes';
import { AppProviders } from '../../../app/providers';
import { createIdentityClient } from '../../../shared/api/identity-client';
import {
  SESSION_UNREACHABLE_BODY,
  SESSION_UNREACHABLE_TITLE,
  UNEXPECTED_MESSAGE,
} from '../lib/copy';

/**
 * Boot at the protected home of a visitor whose API answers something the panel
 * cannot read (S26). The request arrived, so the panel must not claim that the
 * server is unreachable: no session can be established either way, but only a
 * real connection failure may say so.
 */
function renderBoot(fetchImpl: typeof fetch): void {
  render(
    <AppProviders
      probe={() => Promise.resolve(true)}
      identity={createIdentityClient({ fetchImpl })}
    >
      <MemoryRouter initialEntries={['/']}>
        <AppRoutes />
      </MemoryRouter>
    </AppProviders>,
  );
}

/** A 200 answer with a body that is not JSON, like a proxy or a static server. */
function htmlAnswer(): Response {
  return new Response('<!doctype html>', {
    status: 200,
    headers: { 'content-type': 'text/html' },
  });
}

/** `true` for the boot session read, the first request of `bootSession`. */
function isSessionRead(input: RequestInfo | URL): boolean {
  const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
  return url === IDENTITY_PATHS.session;
}

describe('boot with an unusable answer (S26)', () => {
  it('reports a 2xx session answer that is not JSON as unexpected, not unreachable', async () => {
    renderBoot(() => Promise.resolve(htmlAnswer()));

    expect(await screen.findByText(UNEXPECTED_MESSAGE)).toBeTruthy();
    expect(screen.queryByText(SESSION_UNREACHABLE_TITLE)).toBeNull();
    expect(screen.queryByText(SESSION_UNREACHABLE_BODY)).toBeNull();
  });

  it('reports a 2xx setup status answer that is not JSON as unexpected, not unreachable', async () => {
    const fetchImpl: typeof fetch = (input) =>
      Promise.resolve(isSessionRead(input) ? new Response('', { status: 401 }) : htmlAnswer());

    renderBoot(fetchImpl);

    expect(await screen.findByText(UNEXPECTED_MESSAGE)).toBeTruthy();
    expect(screen.queryByText(SESSION_UNREACHABLE_TITLE)).toBeNull();
    expect(screen.queryByText(SESSION_UNREACHABLE_BODY)).toBeNull();
  });
});
