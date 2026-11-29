import type { JSX } from 'react';
import { Link } from 'react-router';
import { Button } from '../../../shared/ui/button';
import { NO_PERMISSION_BODY, NO_PERMISSION_TITLE } from '../lib/copy';

/**
 * Shown instead of a screen the signed-in role may not open (S17). It says so
 * plainly and offers the way back, instead of hiding the URL silently.
 */
export function NoPermission(): JSX.Element {
  return (
    <section aria-labelledby="page-title" className="mx-auto max-w-2xl">
      <h1 id="page-title" className="text-2xl font-semibold tracking-tight">
        {NO_PERMISSION_TITLE}
      </h1>
      <p className="mt-2 text-sm text-muted-foreground">{NO_PERMISSION_BODY}</p>
      <Button asChild variant="outline" className="mt-4">
        <Link to="/ajustes">Volver a Ajustes</Link>
      </Button>
    </section>
  );
}
