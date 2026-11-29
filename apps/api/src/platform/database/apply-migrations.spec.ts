import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultMigrationsFolder } from './apply-migrations';

/**
 * S9: the versioned SQL the deployment applies must be in the image and under the
 * same relative path from `src/` (vitest, the integration harness) and from
 * `dist/` (the container), because the CLI resolves it with `__dirname`.
 */
describe('migrations folder', () => {
  const folder = defaultMigrationsFolder();

  it('resolves to apps/api/drizzle from the source layout', () => {
    expect(folder.endsWith(join('apps', 'api', 'drizzle'))).toBe(true);
  });

  it('holds the journal and every migration the journal lists', () => {
    const journalPath = join(folder, 'meta', '_journal.json');
    expect(existsSync(journalPath)).toBe(true);

    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      dialect: string;
      entries: { tag: string }[];
    };

    expect(journal.dialect).toBe('postgresql');
    expect(journal.entries.length).toBeGreaterThan(0);
    for (const entry of journal.entries) {
      const file = join(folder, `${entry.tag}.sql`);
      expect(existsSync(file), `falta ${entry.tag}.sql`).toBe(true);
      // Drizzle splits migrations on this marker; a file without it is one
      // statement and would silently drop the rest.
      const sql = readFileSync(file, 'utf8');
      expect(sql.trim().length).toBeGreaterThan(0);
      expect(sql).toContain(';');
    }
  });
});
