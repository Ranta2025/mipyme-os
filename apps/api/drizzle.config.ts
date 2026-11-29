/**
 * Schema source and output folder of the versioned SQL migrations (S9).
 *
 * `npm run db:generate` (drizzle-kit 0.31.11, a dev dependency) reads the drizzle
 * schema and writes plain SQL under `apps/api/drizzle`, which is reviewed and
 * committed; `npm run db:migrate` applies what is pending. Generating never needs
 * a database, so the SQL can be produced and reviewed on the 6 GB machine without
 * starting the stack.
 *
 * The typed helper of drizzle-kit is not imported: this file is checked by the
 * project's `tsc` run, which would otherwise demand the generator's own types
 * everywhere, even in a checkout where the dev dependency is not installed.
 */
export default {
  dialect: 'postgresql',
  schema: './src/modules/identity/infrastructure/identity.schema.ts',
  out: './drizzle',
  dbCredentials: { url: process.env['DATABASE_URL'] ?? '' },
  strict: true,
  verbose: true,
} as const satisfies Record<string, unknown>;
