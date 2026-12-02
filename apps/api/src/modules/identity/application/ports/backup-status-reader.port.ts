/**
 * Driven port: the text of the backup status file (S51).
 *
 * The API never sees the dumps: it reads one small JSON file from the
 * `backup-status` volume, mounted read-only. This port is the only way the use
 * case touches it, so the use case can be tested with a fake and the adapter can
 * be tested without a database.
 *
 * The contract is deliberately narrow, and the narrower half is the failure one:
 * `readText()` answers `undefined` for a missing file, an unreadable one, a path
 * that is not a file and a file past the cap, and it **never throws**. A backup
 * that failed, a volume that was not mounted or a file that is being rewritten
 * must answer `unknown` with HTTP 200, never a 500 that hides the panel (S51).
 *
 * The read is bounded and asynchronous for the same reason: the panel and the
 * API keep working while a backup runs, so the status read can never block the
 * process on a huge file or on a slow disk.
 */
export const BACKUP_STATUS_READER = Symbol('BackupStatusReader');

/**
 * Largest file the reader looks at. `status.json` is a few hundred bytes, so
 * anything past this is not the status file the writer made; refusing it keeps
 * the read bounded without deciding what the file "should" say.
 */
export const MAX_BACKUP_STATUS_BYTES = 64 * 1024;

export interface BackupStatusReader {
  /**
   * Text of the status file, or `undefined` when it cannot be read. Never throws
   * and never returns more than `MAX_BACKUP_STATUS_BYTES` bytes.
   */
  readText(): Promise<string | undefined>;
}
