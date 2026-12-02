import { API_V1_BASE_PATH } from './identity.js';

/**
 * Backups contracts (S48, S51, S52).
 *
 * Three pieces of the install share this file: the `backup` service writes
 * `status.json` (S48), the API reads it and answers `GET /api/v1/backups/status`
 * (S51), and the panel renders that answer (S52). The names, the closed sets and
 * the file format below are therefore a contract: changing a field name means
 * changing the writer, the reader and the screen in the same step.
 *
 * Nothing here carries a dump, a connection string, a password or a driver
 * message. The API never sees the dump files: it reads one JSON file from the
 * `backup-status` volume, mounted read-only (S51).
 */

/** Name of the file the service writes, inside the `backup-status` volume (S48). */
export const BACKUP_STATUS_FILE_NAME = 'status.json';

/**
 * Variable with the path of that file, read by the API (S51). The web container
 * never reads it and the panel never receives it.
 */
export const BACKUP_STATUS_FILE_ENV = 'BACKUP_STATUS_PATH';

/**
 * Value of `BACKUP_STATUS_PATH` when the variable is not set: the read-only
 * mount of the `backup-status` volume in the `api` service (S51).
 */
export const BACKUP_STATUS_DEFAULT_FILE_PATH = `/backup-status/${BACKUP_STATUS_FILE_NAME}`;

/** `GET`: one read of the status file, `Cache-Control: no-store` (S51). */
export const BACKUP_STATUS_API_PATH = `${API_V1_BASE_PATH}/backups/status`;

/** Version of the `status.json` format below. Any other value is `unknown` (S51). */
export const BACKUP_STATUS_SCHEMA_VERSION = 1;

/**
 * Every state `GET /api/v1/backups/status` can answer, in the order of S51:
 *
 * - `never`: no successful backup exists yet (`lastSuccess` is `null`).
 * - `ok`: a successful backup exists and is not stale.
 * - `stale`: the newest success is older than
 *   `BACKUP_STALE_INTERVAL_MULTIPLIER` times `intervalHours`.
 * - `failed`: the last attempt failed (and, when a success exists, it is not
 *   stale; `stale` wins over `failed`, because a growing gap in the backups is
 *   the graver fact).
 * - `unknown`: the file is missing, unreadable or invalid. Never an HTTP 500.
 */
export const BACKUP_STATES = ['never', 'ok', 'stale', 'failed', 'unknown'] as const;

/** One state of the closed set above. The screen switches on these five values. */
export type BackupState = (typeof BACKUP_STATES)[number];

/**
 * Fixed set of failure codes of S48. Every failure ends in one of these, so a
 * driver message, a path, a password or a stack trace never reaches the file and
 * therefore never reaches a client.
 */
export const BACKUP_FAILURE_CODES = [
  'dir_not_writable',
  'database_unreachable',
  'dump_failed',
  'verify_failed',
  'disk_full',
  'unexpected',
] as const;

/** One reason a backup attempt failed (S48). */
export type BackupFailureCode = (typeof BACKUP_FAILURE_CODES)[number];

/**
 * A backup counts as `stale` once its newest success is older than twice the
 * configured interval (S51): one missed run is a warning, two in a row is a
 * state the screen must report.
 */
export const BACKUP_STALE_INTERVAL_MULTIPLIER = 2;

/** Result of one attempt: it ended with a valid backup, or it did not (S48). */
export type BackupAttemptResult = 'ok' | 'failed';

/** The last attempt, whatever its result (S48). */
export interface BackupStatusAttempt {
  /** Instant of the attempt, ISO 8601 in UTC (`2026-12-03T03:00:00Z`). */
  readonly at: string;
  readonly result: BackupAttemptResult;
}

/**
 * The newest valid backup: the one the screen shows. A failed attempt never
 * changes these fields, so the panel keeps reporting the last file that really
 * exists (S48).
 */
export interface BackupStatusSuccess {
  /** Instant the valid backup was written, ISO 8601 in UTC. */
  readonly at: string;
  /** File name of S44: `mipyme-<UTC yyyymmddThhmmssZ>.dump`. */
  readonly fileName: string;
  /** Size of the dump in bytes (the `.dump`, not its `.sha256`). */
  readonly sizeBytes: number;
  /** Checksum of the dump, 64 lowercase hexadecimal characters. */
  readonly sha256: string;
  /**
   * Rows per application table, as the tested restore counted them (S47). Only
   * information: no rule is decided from these numbers.
   */
  readonly rowCounts: Readonly<Record<string, number>>;
}

/**
 * The `status.json` file of S48, written by the `backup` service and read by the
 * API. This is the whole format: a top-level JSON object with exactly these five
 * fields, no extras. The reader answers `unknown` for anything else, so both
 * sides can rely on the shape without a version negotiation.
 *
 * ```json
 * {
 *   "schemaVersion": 1,
 *   "intervalHours": 24,
 *   "lastAttempt": { "at": "2026-12-03T03:00:00Z", "result": "failed" },
 *   "lastSuccess": {
 *     "at": "2026-12-02T03:00:00Z",
 *     "fileName": "mipyme-20261202T030000Z.dump",
 *     "sizeBytes": 1048576,
 *     "sha256": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
 *     "rowCounts": { "business": 1, "identity_user": 4, "identity_audit_log": 128 }
 *   },
 *   "failureCode": "database_unreachable"
 * }
 * ```
 *
 * Rules the writer (T19) and the strict reader (T20) both apply:
 *
 * - `schemaVersion` is `BACKUP_STATUS_SCHEMA_VERSION`. Any other value, a
 *   missing field or a field of the wrong type makes the API answer `unknown`.
 * - `intervalHours` is the effective `BACKUP_INTERVAL_HOURS`, a finite number
 *   greater than zero. Without it `stale` cannot be decided.
 * - `lastAttempt.at` and `lastSuccess.at` are ISO 8601 instants in UTC. An
 *   instant that does not parse makes the file invalid.
 * - `lastSuccess` is `null` until the first valid backup, and a failed attempt
 *   leaves it untouched (S48).
 * - `failureCode` is one of `BACKUP_FAILURE_CODES` when `lastAttempt.result` is
 *   `failed`, and `null` when it is `ok`. The writer never puts a driver message,
 *   a path, a password or a stack trace in it.
 * - The file is written atomically: a temporary file in the same volume, then a
 *   rename (S48), so a reader never sees a half-written status.
 */
export interface BackupStatusFile {
  readonly schemaVersion: number;
  readonly intervalHours: number;
  readonly lastAttempt: BackupStatusAttempt;
  readonly lastSuccess: BackupStatusSuccess | null;
  readonly failureCode: BackupFailureCode | null;
}

/**
 * Body of `GET /api/v1/backups/status` (S51), the only backups shape a client
 * ever sees: the state, the two instants, the size of the newest valid backup
 * and, for a failure, its code. There is no file name, no path and no dump.
 *
 * - `never`: `lastSuccessAt` and `sizeBytes` are `null`; `failureCode` may carry
 *   the reason of the last failed attempt.
 * - `ok` and `stale`: `lastSuccessAt` and `sizeBytes` are set; `failureCode` is
 *   `null` unless the last attempt failed.
 * - `failed`: `failureCode` is set, and `lastSuccessAt` and `sizeBytes` still
 *   describe the newest valid backup, if any.
 * - `unknown`: the file is missing, unreadable or invalid, so every field except
 *   `state` is `null`. The endpoint answers 200 all the same.
 *
 * The capability is `viewBackups` (`owner` and `admin`, S51); the panel shows the
 * state in plain Spanish and never offers to take or restore a backup (S52).
 */
export interface BackupStatusResponse {
  readonly state: BackupState;
  /** Instant of the last attempt, `null` when nothing was recorded (or `unknown`). */
  readonly lastAttemptAt: string | null;
  /** Instant of the newest valid backup, `null` when none exists. */
  readonly lastSuccessAt: string | null;
  /** Size in bytes of the newest valid backup, `null` when none exists. */
  readonly sizeBytes: number | null;
  /** Why the last attempt failed, `null` when it succeeded or nothing is known. */
  readonly failureCode: BackupFailureCode | null;
}
