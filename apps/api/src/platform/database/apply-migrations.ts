import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

/**
 * Applies the versioned SQL migrations (S9).
 *
 * One implementation, two entry points: `migrate.ts` for the explicit command and
 * for the Compose `migrate` service, and the integration harness, which runs the
 * same SQL against its throwaway schema so the suite proves what the deployment
 * runs instead of a hand-made schema.
 *
 * The journal lives in `migrationsSchema` (default `drizzle`); the statements of
 * the migration files are unqualified, so they land in the first schema of the
 * connection's `search_path` — `public` in the deployment, the throwaway schema
 * in the tests.
 */
export interface ApplyMigrationsOptions {
  readonly databaseUrl: string;
  readonly migrationsFolder?: string;
  readonly migrationsSchema?: string;
}

/**
 * `apps/api/drizzle`, both from `src/` (vitest, node with type stripping) and
 * from `dist/` (the container): the folder is three levels above this file in
 * both layouts.
 */
export function defaultMigrationsFolder(): string {
  return join(__dirname, '../../../drizzle');
}

export async function applyMigrations(options: ApplyMigrationsOptions): Promise<void> {
  const pool = new pg.Pool({
    connectionString: options.databaseUrl,
    max: 1,
    application_name: 'mipyme-os-migrations',
    connectionTimeoutMillis: 10_000,
  });

  try {
    await migrate(drizzle(pool), {
      migrationsFolder: options.migrationsFolder ?? defaultMigrationsFolder(),
      ...(options.migrationsSchema !== undefined
        ? { migrationsSchema: options.migrationsSchema }
        : {}),
    });
  } finally {
    await pool.end();
  }
}
