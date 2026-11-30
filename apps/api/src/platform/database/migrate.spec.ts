import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * S9, S24, S27: the explicit migration command, proven without a database.
 *
 * `migrate.ts` is the entry point of `npm run db:migrate` and of the Compose
 * `migrate` service, so what it does with its environment and with a failure is
 * part of the deployment: it applies what is pending, creates or updates the role
 * the API logs in with (S24, idempotently, on every run), prints one JSON line per
 * outcome, and exits non-zero when it could not do it. The SQL itself is proven by
 * the integration suite; here `applyMigrations`, `applyApplicationRole` and the
 * local `.env` reader are replaced by fakes, nothing connects, and no real
 * environment is touched.
 */

const cli = vi.hoisted(() => ({
  applyMigrations: vi.fn(),
  applyApplicationRole: vi.fn(),
  loadLocalEnvironmentFile: vi.fn(),
  stdout: [] as string[],
  stderr: [] as string[],
}));

vi.mock('./apply-migrations', () => ({ applyMigrations: cli.applyMigrations }));
vi.mock('./application-role', () => ({
  applyApplicationRole: cli.applyApplicationRole,
  DEFAULT_APPLICATION_ROLE: 'mipyme_app',
}));
vi.mock('../config/local-env', () => ({
  loadLocalEnvironmentFile: cli.loadLocalEnvironmentFile,
}));

/** Fake but well-formed: the passwords are what a log line must never carry. */
const DATABASE_URL = 'postgres://mipyme:secreto@127.0.0.1:55433/mipyme';
const APP_PASSWORD = 'clave-de-la-api';
const ENVIRONMENT_VARIABLES = [
  'DATABASE_URL',
  'DATABASE_APP_USER',
  'DATABASE_APP_PASSWORD',
] as const;
const originalEnvironment = new Map(
  ENVIRONMENT_VARIABLES.map((variable) => [variable, process.env[variable]] as const),
);

beforeEach(() => {
  cli.applyMigrations.mockReset();
  cli.applyMigrations.mockResolvedValue(undefined);
  cli.applyApplicationRole.mockReset();
  cli.applyApplicationRole.mockResolvedValue({
    role: 'mipyme_app',
    schema: 'public',
    created: false,
    grants: [{ table: 'business', privileges: ['SELECT', 'INSERT'] }],
  });
  cli.loadLocalEnvironmentFile.mockReset();
  cli.stdout.length = 0;
  cli.stderr.length = 0;
  for (const variable of ENVIRONMENT_VARIABLES) {
    delete process.env[variable];
  }
  process.exitCode = undefined;
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array): boolean => {
    cli.stdout.push(chunk.toString());
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array): boolean => {
    cli.stderr.push(chunk.toString());
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  for (const [variable, value] of originalEnvironment) {
    if (value === undefined) {
      delete process.env[variable];
    } else {
      process.env[variable] = value;
    }
  }
});

/** Imports the CLI, which runs `main()` on load, and waits for its report line. */
async function runCli(): Promise<void> {
  vi.resetModules();
  await import('./migrate.js');
  await vi.waitFor(() => {
    expect(cli.stdout.length + cli.stderr.length).toBeGreaterThan(0);
  });
}

function lines(written: readonly string[]): Record<string, unknown>[] {
  return written.map((line) => {
    expect(line.endsWith('\n')).toBe(true);
    return JSON.parse(line) as Record<string, unknown>;
  });
}

describe('migrate CLI (S9)', () => {
  it('applies the migrations of DATABASE_URL and reports the success', async () => {
    process.env['DATABASE_URL'] = DATABASE_URL;
    process.env['DATABASE_APP_PASSWORD'] = APP_PASSWORD;

    await runCli();

    expect(cli.applyMigrations).toHaveBeenCalledTimes(1);
    expect(cli.applyMigrations).toHaveBeenCalledWith({ databaseUrl: DATABASE_URL });
    // The local `.env` is consulted first, so `npm run db:migrate` also works
    // without exporting the variable by hand.
    expect(cli.loadLocalEnvironmentFile).toHaveBeenCalledTimes(1);
    const [entry] = lines(cli.stdout);
    expect(entry?.['msg']).toBe('migrations.applied');
    expect(entry?.['level']).toBe('info');
    expect(typeof entry?.['time']).toBe('string');
    expect(cli.stderr).toEqual([]);
    expect(process.exitCode).toBeUndefined();
  });

  it('creates or updates the application role after the migrations, with the default name (S24)', async () => {
    process.env['DATABASE_URL'] = DATABASE_URL;
    process.env['DATABASE_APP_PASSWORD'] = APP_PASSWORD;

    await runCli();

    // The owner connection applies the schema and then creates or updates the
    // login role the API will use, on every run: that is what makes an existing
    // volume end up with the same grants as a fresh one.
    expect(cli.applyApplicationRole).toHaveBeenCalledTimes(1);
    expect(cli.applyApplicationRole).toHaveBeenCalledWith({
      adminDatabaseUrl: DATABASE_URL,
      role: 'mipyme_app',
      password: APP_PASSWORD,
    });
    const [entry] = lines(cli.stdout);
    expect(entry?.['applicationRole']).toEqual({ role: 'mipyme_app', created: false, tables: 1 });
    // Neither the password nor the owner's URL may appear in what the container
    // prints.
    const printed = [...cli.stdout, ...cli.stderr].join('');
    expect(printed).not.toContain(APP_PASSWORD);
    expect(printed).not.toContain('secreto');
  });

  it('uses DATABASE_APP_USER when the deployment renames the role', async () => {
    process.env['DATABASE_URL'] = DATABASE_URL;
    process.env['DATABASE_APP_PASSWORD'] = APP_PASSWORD;
    process.env['DATABASE_APP_USER'] = 'mipyme_panel';

    await runCli();

    expect(cli.applyApplicationRole).toHaveBeenCalledWith({
      adminDatabaseUrl: DATABASE_URL,
      role: 'mipyme_panel',
      password: APP_PASSWORD,
    });
  });

  it('refuses to run without the password of the application role (S24)', async () => {
    process.env['DATABASE_URL'] = DATABASE_URL;

    await runCli();

    // Leaving the role with an old or empty password would silently break the
    // API, so the run stops before touching the schema.
    expect(cli.applyMigrations).not.toHaveBeenCalled();
    expect(cli.applyApplicationRole).not.toHaveBeenCalled();
    expect(lines(cli.stderr)[0]).toMatchObject({
      msg: 'migrate.failed',
      level: 'error',
      error: 'Falta DATABASE_APP_PASSWORD en el entorno: es la contraseña del rol con el que se conecta la API.',
    });
    expect(process.exitCode).toBe(1);
  });

  it('fails with a clear message and no migration when DATABASE_URL is missing', async () => {
    await runCli();

    expect(cli.applyMigrations).not.toHaveBeenCalled();
    const [entry] = lines(cli.stderr);
    expect(entry).toMatchObject({
      msg: 'migrate.failed',
      level: 'error',
      error: 'Falta DATABASE_URL en el entorno.',
    });
    expect(process.exitCode).toBe(1);
  });

  it('reports a failed migration, exits non-zero and never echoes the URL', async () => {
    process.env['DATABASE_URL'] = DATABASE_URL;
    process.env['DATABASE_APP_PASSWORD'] = APP_PASSWORD;
    cli.applyMigrations.mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:55433'));

    await runCli();

    const [entry] = lines(cli.stderr);
    expect(entry).toMatchObject({
      msg: 'migrate.failed',
      error: 'connect ECONNREFUSED 127.0.0.1:55433',
    });
    expect(cli.stderr.join('')).not.toContain('secreto');
    expect(process.exitCode).toBe(1);
  });

  it('reports a failed role update and exits non-zero, so the API never starts on a half deployment', async () => {
    process.env['DATABASE_URL'] = DATABASE_URL;
    process.env['DATABASE_APP_PASSWORD'] = APP_PASSWORD;
    cli.applyApplicationRole.mockRejectedValueOnce(
      new Error('El nombre del rol de la aplicación no es válido.'),
    );

    await runCli();

    expect(cli.applyMigrations).toHaveBeenCalledTimes(1);
    expect(lines(cli.stderr)[0]).toMatchObject({ msg: 'migrate.failed' });
    expect(process.exitCode).toBe(1);
  });

  it('treats a blank DATABASE_URL like a missing one', async () => {
    process.env['DATABASE_URL'] = '   ';
    process.env['DATABASE_APP_PASSWORD'] = APP_PASSWORD;

    await runCli();

    expect(cli.applyMigrations).not.toHaveBeenCalled();
    expect(lines(cli.stderr)[0]?.['error']).toBe('Falta DATABASE_URL en el entorno.');
    expect(process.exitCode).toBe(1);
  });
});
