import { resolve } from 'node:path';
import { applyMigrations } from './apply-migrations';
import { DEFAULT_APPLICATION_ROLE, applyApplicationRole } from './application-role';
import { loadLocalEnvironmentFile } from '../config/local-env';

/**
 * Explicit migration command (S9): `npm run db:migrate --workspace @mipyme-os/api`
 * from the repository root, or `node apps/api/dist/platform/database/migrate.js`
 * inside the image (Compose runs it as the `migrate` service before the API
 * starts, so `docker compose up` also applies the schema).
 *
 * It applies what is pending and exits: migrations never run from `main.ts`, so
 * the API cannot start serving requests against a schema nobody applied.
 *
 * Then it creates or updates the login role the API connects with (S24). The
 * connection of `DATABASE_URL` is the **owner** of the schema and does both
 * things; the API gets another role, limited to the privileges it uses, so a
 * failed statement or a compromised process can neither read history it should
 * not, nor undo the append-only rule of the audit trail. Doing it here, on every
 * run, is what makes an existing volume with data end up with the same roles and
 * grants as a fresh install: the SQL migrations are applied once, the role is
 * reconciled every time.
 *
 * `DATABASE_APP_USER` (default `mipyme_app`) and `DATABASE_APP_PASSWORD` name and
 * authenticate that role. The password is required: without it the role would keep
 * an old password the API no longer presents, and the failure would surface as the
 * API being unable to connect after a deployment that reported success.
 */
function read(variable: string): string | undefined {
  const raw = process.env[variable]?.trim();
  return raw === undefined || raw === '' ? undefined : raw;
}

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

  const databaseUrl = read('DATABASE_URL');
  if (databaseUrl === undefined) {
    reportFailure(new Error('Falta DATABASE_URL en el entorno.'));
    process.exitCode = 1;
    return;
  }

  const applicationPassword = read('DATABASE_APP_PASSWORD');
  if (applicationPassword === undefined) {
    reportFailure(
      new Error(
        'Falta DATABASE_APP_PASSWORD en el entorno: es la contraseña del rol con el que se conecta la API.',
      ),
    );
    process.exitCode = 1;
    return;
  }
  const applicationRole = read('DATABASE_APP_USER') ?? DEFAULT_APPLICATION_ROLE;

  await applyMigrations({ databaseUrl });
  const applied = await applyApplicationRole({
    adminDatabaseUrl: databaseUrl,
    role: applicationRole,
    password: applicationPassword,
  });

  process.stdout.write(
    `${JSON.stringify({
      time: new Date().toISOString(),
      level: 'info',
      msg: 'migrations.applied',
      // The role, whether it had to be created and how many tables got their
      // grants. Never the password, never DATABASE_URL.
      applicationRole: {
        role: applied.role,
        created: applied.created,
        tables: applied.grants.length,
      },
    })}\n`,
  );
}

void main().catch((error: unknown) => {
  reportFailure(error);
  process.exitCode = 1;
});
