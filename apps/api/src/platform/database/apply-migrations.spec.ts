import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * S9, S25, S27: the versioned SQL the deployment applies must be in the image and
 * under the same relative path from `src/` (vitest, the integration harness) and
 * from `dist/` (the container), because the CLI resolves it with `__dirname`.
 *
 * The wiring of `applyMigrations` is proven here with the driver and the migrator
 * replaced by fakes: that a real PostgreSQL accepts the SQL is the job of the
 * integration suite, which runs this same function against its throwaway schema.
 * Nothing in this file reads an environment variable or needs a database.
 */

const driver = vi.hoisted(() => ({
  migrate: vi.fn(),
  drizzle: vi.fn((pool: unknown) => ({ pool })),
  poolConfigs: [] as unknown[],
  pools: [] as unknown[],
  end: vi.fn(),
}));

vi.mock('drizzle-orm/node-postgres/migrator', () => ({ migrate: driver.migrate }));
vi.mock('drizzle-orm/node-postgres', () => ({ drizzle: driver.drizzle }));
vi.mock('pg', () => ({
  default: {
    Pool: class {
      constructor(config: unknown) {
        driver.poolConfigs.push(config);
        driver.pools.push(this);
      }

      async end(): Promise<void> {
        await driver.end();
      }
    },
  },
}));

import { applyMigrations, defaultMigrationsFolder } from './apply-migrations';

const DATABASE_URL = 'postgres://mipyme:mipyme@127.0.0.1:55433/mipyme';

beforeEach(() => {
  driver.migrate.mockReset();
  driver.migrate.mockResolvedValue(undefined);
  driver.drizzle.mockClear();
  driver.poolConfigs.length = 0;
  driver.pools.length = 0;
  driver.end.mockReset();
  driver.end.mockResolvedValue(undefined);
});

describe('applyMigrations (S9)', () => {
  it('applies the default folder over one pooled connection and closes it', async () => {
    await applyMigrations({ databaseUrl: DATABASE_URL });

    expect(driver.poolConfigs).toEqual([
      {
        connectionString: DATABASE_URL,
        max: 1,
        application_name: 'mipyme-os-migrations',
        connectionTimeoutMillis: 10_000,
      },
    ]);
    expect(driver.migrate).toHaveBeenCalledTimes(1);
    // The migrator receives the drizzle handle of that one pool, over the journal
    // folder `defaultMigrationsFolder` resolves to.
    expect(driver.drizzle).toHaveBeenCalledWith(driver.pools[0]);
    const [database, options] = driver.migrate.mock.calls[0] as [unknown, unknown];
    expect(database).toEqual({ pool: driver.pools[0] });
    expect(options).toEqual({ migrationsFolder: defaultMigrationsFolder() });
    expect(driver.end).toHaveBeenCalledTimes(1);
  });

  it('applies the folder and the journal schema it is given', async () => {
    await applyMigrations({
      databaseUrl: DATABASE_URL,
      migrationsFolder: '/app/migraciones',
      migrationsSchema: 'it_abc123',
    });

    expect(driver.migrate.mock.calls[0]?.[1]).toEqual({
      migrationsFolder: '/app/migraciones',
      migrationsSchema: 'it_abc123',
    });
  });

  it('closes the pool and rethrows when a migration fails', async () => {
    const failure = new Error('syntax error at or near "create"');
    driver.migrate.mockRejectedValueOnce(failure);

    await expect(applyMigrations({ databaseUrl: DATABASE_URL })).rejects.toBe(failure);

    // A leaked pool would keep the process (and the Compose `migrate` service)
    // alive after the failure.
    expect(driver.end).toHaveBeenCalledTimes(1);
  });
});

describe('migrations folder (S9, S25)', () => {
  const folder = defaultMigrationsFolder();
  const BREAKPOINT = '--> statement-breakpoint';

  interface Journal {
    readonly dialect: string;
    readonly entries: readonly { readonly tag: string }[];
  }

  function journal(): Journal {
    const journalPath = join(folder, 'meta', '_journal.json');
    expect(existsSync(journalPath)).toBe(true);
    return JSON.parse(readFileSync(journalPath, 'utf8')) as Journal;
  }

  /**
   * SQL with its comments and dollar-quoted function bodies removed, so the `;`
   * that remain are the terminators of the statement itself: a body keeps its own
   * `;` and a comment may contain one without ending anything.
   */
  function withoutBodiesAndComments(sql: string): string {
    return sql.replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/gu, '$$body$$').replace(/--[^\n]*/gu, '');
  }

  function statementTerminators(sql: string): number {
    return (withoutBodiesAndComments(sql).match(/;/gu) ?? []).length;
  }

  it('resolves to apps/api/drizzle from the source layout', () => {
    expect(folder.endsWith(join('apps', 'api', 'drizzle'))).toBe(true);
  });

  it('holds the journal and every migration the journal lists', () => {
    const listed = journal();

    expect(listed.dialect).toBe('postgresql');
    expect(listed.entries.length).toBeGreaterThan(0);
    for (const entry of listed.entries) {
      const file = join(folder, `${entry.tag}.sql`);
      expect(existsSync(file), `falta ${entry.tag}.sql`).toBe(true);
      expect(readFileSync(file, 'utf8').trim().length).toBeGreaterThan(0);
    }
  });

  /**
   * What the marker is for: drizzle splits a migration on
   * `--> statement-breakpoint` and executes each piece as one statement. A file
   * that joined two statements without the marker would run them in a single
   * round trip, and the failure of one would point at the whole piece.
   *
   * So each piece must be exactly one statement: non-empty and ending with a
   * single `;` once comments and dollar-quoted bodies are out of the way.
   */
  it('splits every migration on the breakpoint marker, one statement per piece', () => {
    for (const entry of journal().entries) {
      const sql = readFileSync(join(folder, `${entry.tag}.sql`), 'utf8');
      const pieces = sql.split(BREAKPOINT);

      for (const [index, piece] of pieces.entries()) {
        const statement = piece.trim();
        expect(statement, `${entry.tag}.sql pieza ${index} vacía`).not.toBe('');
        expect(
          statementTerminators(piece),
          `${entry.tag}.sql pieza ${index} no es una sola sentencia`,
        ).toBe(1);
      }
    }
  });

  it('never leaves a breakpoint marker at the edge of a file', () => {
    for (const entry of journal().entries) {
      const sql = readFileSync(join(folder, `${entry.tag}.sql`), 'utf8').trim();

      expect(sql.startsWith(BREAKPOINT), `${entry.tag}.sql`).toBe(false);
      // Trailing whitespace after the last `;` is fine; a trailing marker is not.
      expect(sql.endsWith(BREAKPOINT), `${entry.tag}.sql`).toBe(false);
    }
  });
});
