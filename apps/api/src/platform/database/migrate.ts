import { resolve } from 'node:path';
import { applyMigrations } from './apply-migrations';
import { loadLocalEnvironmentFile } from '../config/local-env';

/**
 * Explicit migration command (S9): `npm run db:migrate --workspace @mipyme-os/api`
 * from the repository root, or `node apps/api/dist/platform/database/migrate.js`
 * inside the image (Compose runs it as the `migrate` service before the API
 * starts, so `docker compose up` also applies the schema).
 *
 * It applies what is pending and exits: migrations never run from `main.ts`, so
 * the API cannot start serving requests against a schema nobody applied.
 */
function reportFailure(error: unknown): void {
  const entry = {
    time: new Date().toISOString(),
    level: 'error',
    msg: 'migrate.failed',
    // Never echo DATABASE_URL: it carries the password.
    error: error instanceof Error ? error.message : String(error),
  };
  process.stderr.write(`${JSON.stringify(entry)}\n`);
}

async function main(): Promise<void> {
  loadLocalEnvironmentFile([
    process.cwd(),
    // `apps/api` and the repository root, both from `src/` and from `dist/`.
    resolve(__dirname, '../../..'),
    resolve(__dirname, '../../../..'),
    resolve(__dirname, '../../../../..'),
  ]);

  const databaseUrl = process.env['DATABASE_URL']?.trim();
  if (databaseUrl === undefined || databaseUrl === '') {
    reportFailure(new Error('Falta DATABASE_URL en el entorno.'));
    process.exitCode = 1;
    return;
  }

  await applyMigrations({ databaseUrl });
  process.stdout.write(
    `${JSON.stringify({ time: new Date().toISOString(), level: 'info', msg: 'migrations.applied' })}\n`,
  );
}

void main().catch((error: unknown) => {
  reportFailure(error);
  process.exitCode = 1;
});
