import type { JSX } from 'react';
import { Link } from 'react-router';

export function NotFoundPage(): JSX.Element {
  return (
    <section aria-labelledby="page-title" className="mx-auto max-w-2xl">
      <h1 id="page-title" className="text-2xl font-semibold tracking-tight">
        Página no encontrada
      </h1>
      <p className="mt-2 text-sm text-muted-foreground">
        La dirección que abriste no existe en el panel. Revisa el enlace o vuelve al inicio.
      </p>
      <Link
        className="mt-6 inline-flex min-h-touch items-center rounded-control text-sm font-medium text-primary underline underline-offset-4"
        to="/"
      >
        Volver al inicio
      </Link>
    </section>
  );
}
