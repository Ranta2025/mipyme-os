import type { JSX, ReactNode } from 'react';

export interface AuthLayoutProps {
  readonly title: string;
  readonly description: string;
  readonly children: ReactNode;
}

/**
 * Frame of the two screens that exist without a session: a single phone-width
 * card centred on the page, outside the shell, with the product name so the
 * visitor knows where the credentials go.
 */
export function AuthLayout({ title, description, children }: AuthLayoutProps): JSX.Element {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 py-8 text-foreground">
      <section
        aria-labelledby="page-title"
        className="w-full max-w-md rounded-panel border border-border bg-card p-6"
      >
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          MiPyME OS
        </p>
        <h1 id="page-title" className="mt-1 text-2xl font-semibold tracking-tight">
          {title}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">{description}</p>
        <div className="mt-6">{children}</div>
      </section>
    </main>
  );
}
