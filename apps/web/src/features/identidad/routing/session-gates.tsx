import type { JSX } from 'react';
import { Link } from 'react-router';
import { useSession } from '../../../shared/session/session-provider';
import { Button } from '../../../shared/ui/button';
import {
  OFFLINE_HELP_LINK_LABEL,
  SESSION_LOADING_MESSAGE,
  SESSION_UNEXPECTED_TITLE,
  SESSION_UNREACHABLE_BODY,
  SESSION_UNREACHABLE_TITLE,
  UNEXPECTED_MESSAGE,
} from '../lib/copy';
import { IDENTITY_ROUTES } from '../lib/routes';

/** Shown instead of the routes while the boot session read is in flight. */
export function SessionLoading(): JSX.Element {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 text-foreground">
      <p role="status" className="text-sm text-muted-foreground">
        {SESSION_LOADING_MESSAGE}
      </p>
    </main>
  );
}

/**
 * Shown instead of the routes when the API does not answer (S8): the panel
 * cannot know the session, so it says the server is unreachable and offers a
 * retry instead of guessing or blaming the credentials.
 */
export function SessionUnreachable(): JSX.Element {
  const { reload } = useSession();

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 py-8 text-foreground">
      <section
        aria-labelledby="page-title"
        className="w-full max-w-md rounded-panel border border-border bg-card p-6"
      >
        <h1 id="page-title" className="text-xl font-semibold tracking-tight">
          {SESSION_UNREACHABLE_TITLE}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">{SESSION_UNREACHABLE_BODY}</p>
        <Button className="mt-4" onClick={reload}>
          Reintentar
        </Button>
        {/* The offline help needs no session, so it stays reachable from here (S26). */}
        <p className="mt-4 text-sm">
          <Link
            to={IDENTITY_ROUTES.offline}
            className="inline-flex min-h-touch items-center font-medium text-primary underline underline-offset-4"
          >
            {OFFLINE_HELP_LINK_LABEL}
          </Link>
        </p>
      </section>
    </main>
  );
}

/**
 * Shown instead of the routes when the API answered a body the panel cannot use
 * (S26): the request arrived, so the panel must not say the server is
 * unreachable, and the offline help stays one link away.
 */
export function SessionUnexpected(): JSX.Element {
  const { reload } = useSession();

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 py-8 text-foreground">
      <section
        aria-labelledby="page-title"
        className="w-full max-w-md rounded-panel border border-border bg-card p-6"
      >
        <h1 id="page-title" className="text-xl font-semibold tracking-tight">
          {SESSION_UNEXPECTED_TITLE}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">{UNEXPECTED_MESSAGE}</p>
        <Button className="mt-4" onClick={reload}>
          Reintentar
        </Button>
        <p className="mt-4 text-sm">
          <Link
            to={IDENTITY_ROUTES.offline}
            className="inline-flex min-h-touch items-center font-medium text-primary underline underline-offset-4"
          >
            {OFFLINE_HELP_LINK_LABEL}
          </Link>
        </p>
      </section>
    </main>
  );
}
