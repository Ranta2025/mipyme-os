import type { JSX } from 'react';
import { useSession } from '../../../shared/session/session-provider';
import { Button } from '../../../shared/ui/button';
import {
  SESSION_LOADING_MESSAGE,
  SESSION_UNREACHABLE_BODY,
  SESSION_UNREACHABLE_TITLE,
} from '../lib/copy';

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
      </section>
    </main>
  );
}
