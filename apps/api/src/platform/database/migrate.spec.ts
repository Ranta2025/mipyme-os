import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * S9, S27: the explicit migration command, proven without a database.
 *
 * `migrate.ts` is the entry point of `npm run db:migrate` and of the Compose
 * `migrate` service, so what it does with its environment and with a failure is
 * part of the deployment: it applies what is pending, prints one JSON line per
 * outcome, and exits non-zero when it could not do it. The SQL itself is proven
 * by the integration suite; here `applyMigrations` and the local `.env` reader are
 * replaced by fakes, nothing connects, and no real environment is touched.
 */

const cli = vi.hoisted(() => ({
  applyMigrations: vi.fn(),
  loadLocalEnvironmentFile: vi.fn(),
  stdout: [] as string[],
  stderr: [] as string[],
}));

vi.mock('./apply-migrations', () => ({ applyMigrations: cli.applyMigrations }));
vi.mock('../config/local-env', () => ({
  loadLocalEnvironmentFile: cli.loadLocalEnvironmentFile,
}));

/** Fake but well-formed: the password is what a log line must never carry. */
const DATABASE_URL = 'postgres://mipyme:secreto@127.0.0.1:55433/mipyme';
const originalDatabaseUrl = process.env['DATABASE_URL'];

beforeEach(() => {
  cli.applyMigrations.mockReset();
  cli.applyMigrations.mockResolvedValue(undefined);
  cli.loadLocalEnvironmentFile.mockReset();
  cli.stdout.length = 0;
  cli.stderr.length = 0;
  delete process.env['DATABASE_URL'];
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
  if (originalDatabaseUrl === undefined) {
    delete process.env['DATABASE_URL'];
  } else {
    process.env['DATABASE_URL'] = originalDatabaseUrl;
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

  it('treats a blank DATABASE_URL like a missing one', async () => {
    process.env['DATABASE_URL'] = '   ';

    await runCli();

    expect(cli.applyMigrations).not.toHaveBeenCalled();
    expect(lines(cli.stderr)[0]?.['error']).toBe('Falta DATABASE_URL en el entorno.');
    expect(process.exitCode).toBe(1);
  });
});
