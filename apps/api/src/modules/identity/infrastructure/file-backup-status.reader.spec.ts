import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_BACKUP_STATUS_BYTES } from '../application/ports/backup-status-reader.port';
import { FileBackupStatusReader } from './file-backup-status.reader';

/**
 * The filesystem side of the status read (S51).
 *
 * The port promises one thing the use case can rely on: `readText()` answers the
 * file's text or `undefined`, and it never throws. A missing file, a path that is
 * a directory, a permission error or a file past the cap are all the same answer,
 * because the endpoint must answer `unknown` with HTTP 200 instead of a 500 when
 * the backup volume is not there — a failed backup never takes the panel down.
 *
 * The cap is a bound, not a policy: `status.json` is a few hundred bytes, so
 * reading more than a small file would mean the volume holds something else.
 */
let directory = '';
let path = '';

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'mipyme-backup-status-'));
  path = join(directory, 'status.json');
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('FileBackupStatusReader (S51)', () => {
  it('returns the text of the file', async () => {
    const text = '{"schemaVersion":1,"intervalHours":24}';
    await writeFile(path, text, 'utf8');

    expect(await new FileBackupStatusReader(path).readText()).toBe(text);
  });

  it('answers undefined for a file that does not exist', async () => {
    expect(await new FileBackupStatusReader(path).readText()).toBeUndefined();
  });

  it('answers undefined when the path is a directory, not a file', async () => {
    expect(await new FileBackupStatusReader(directory).readText()).toBeUndefined();
  });

  it('answers undefined for an unopenable path instead of throwing', async () => {
    // A NUL byte cannot be part of a path: the open fails without touching disk.
    expect(
      await new FileBackupStatusReader(`${directory}\u0000status.json`).readText(),
    ).toBeUndefined();
  });

  it('reads a file of exactly the cap and refuses one byte more', async () => {
    const exact = 'x'.repeat(MAX_BACKUP_STATUS_BYTES);
    await writeFile(path, exact, 'utf8');
    expect(await new FileBackupStatusReader(path).readText()).toBe(exact);

    const oneMore = 'x'.repeat(MAX_BACKUP_STATUS_BYTES + 1);
    await writeFile(path, oneMore, 'utf8');
    expect(await new FileBackupStatusReader(path).readText()).toBeUndefined();
  });

  it('never throws for a file that disappears between opens', async () => {
    const reader = new FileBackupStatusReader(path);
    await rm(path, { force: true });

    await expect(reader.readText()).resolves.toBeUndefined();
  });
});
