import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import {
  MAX_BACKUP_STATUS_BYTES,
  type BackupStatusReader,
} from '../application/ports/backup-status-reader.port';

/**
 * Reads `status.json` from the path in `BACKUP_STATUS_PATH` (S51).
 *
 * Three properties matter here and each one is deliberate:
 *
 * - **It never throws.** A missing volume (the API started without backups), an
 *   unreadable file (the service wrote it with another user), a path that is a
 *   directory or a value the operating system rejects are all the same answer,
 *   `undefined`, which the use case reports as `unknown`. The endpoint has to
 *   answer 200 with an honest state; a thrown error would become a 500.
 * - **It is bounded.** The file is opened, its size is checked against
 *   `MAX_BACKUP_STATUS_BYTES`, and at most that many bytes are read — plus one,
 *   to catch a file that grew between the check and the read. A large or foreign
 *   file is refused instead of loaded, so the process memory does not depend on
 *   what is mounted.
 * - **It is asynchronous and does not hold a database connection.** The use case
 *   checks the actor first and reads the file afterwards, so a slow disk cannot
 *   keep a transaction open while a backup runs.
 */
export class FileBackupStatusReader implements BackupStatusReader {
  constructor(private readonly path: string) {}

  async readText(): Promise<string | undefined> {
    let handle: FileHandle;
    try {
      handle = await open(this.path, 'r');
    } catch {
      return undefined;
    }

    try {
      const stats = await handle.stat();
      if (!stats.isFile() || stats.size > MAX_BACKUP_STATUS_BYTES) {
        return undefined;
      }
      const buffer = Buffer.alloc(MAX_BACKUP_STATUS_BYTES + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead > MAX_BACKUP_STATUS_BYTES) {
        return undefined;
      }
      return buffer.subarray(0, bytesRead).toString('utf8');
    } catch {
      return undefined;
    } finally {
      await handle.close().catch(() => undefined);
    }
  }
}
