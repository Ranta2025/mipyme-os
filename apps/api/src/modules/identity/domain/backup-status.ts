import {
  BACKUP_FAILURE_CODES,
  BACKUP_STATUS_SCHEMA_VERSION,
  BACKUP_STALE_INTERVAL_MULTIPLIER,
  type BackupFailureCode,
  type BackupStatusAttempt,
  type BackupStatusFile,
  type BackupStatusResponse,
  type BackupStatusSuccess,
} from '@mipyme-os/contracts';

/**
 * The strict reader of `status.json` (S48, S51) and the one state it yields.
 *
 * The file is written by another container, on another volume, and the API only
 * ever sees it read-only. That shape is a contract in `@mipyme-os/contracts`, so
 * this module refuses anything the writer did not mean to write: unknown fields,
 * a different schema version, an interval that cannot decide staleness, an
 * instant that is not an exact UTC ISO 8601 instant, a checksum that is not a
 * checksum, an attempt and a failure code that contradict each other.
 *
 * The answer of a refused file is `unknown`, never a guess and never an error:
 * a missing, half-written or foreign file is a fact about the install the panel
 * must report in plain Spanish, not a 500 that hides the panel behind an error
 * screen (S51, S52).
 *
 * Two of the rules below need the current instant, which is why the reader takes
 * it as a parameter instead of reading the machine clock:
 *
 * - **No instant from the future.** The backup loop refuses a dump file dated
 *   further ahead than the shared tolerance, so the reader refuses a `status.json`
 *   instant dated that far ahead too. A clock gone wrong in the backup container
 *   would otherwise write a success that always looks fresh and silence the
 *   backups (S45, S51).
 * - **A bounded interval.** `stale` is decided from `intervalHours`, so an
 *   interval that is absurdly large would keep a year-old backup looking fresh:
 *   past `MAX_BACKUP_INTERVAL_HOURS` the file is refused.
 *
 * `stale` wins over `failed` when both apply, because a growing gap between
 * backups is the graver fact of the two (the note in the contract).
 */

/**
 * How far ahead of now either instant of the file may be. The backup loop applies
 * the same ten minutes to the dump file names it accepts, so both sides of the
 * `status.json` contract agree on what "from the future" means; the constant is
 * declared on each side because the loop is a shell script and this is TypeScript.
 */
export const BACKUP_STATUS_FUTURE_TOLERANCE_MS = 10 * 60 * 1_000;

/**
 * Largest interval the file may carry: a year of days. Above it `stale` could not
 * mean anything (a backup older than two years would still look fresh), so such a
 * file is a broken one rather than a configuration.
 */
export const MAX_BACKUP_INTERVAL_HOURS = 24 * 366;

/** The whole format: five fields, no extras. */
const FILE_KEYS = ['schemaVersion', 'intervalHours', 'lastAttempt', 'lastSuccess', 'failureCode'];
const ATTEMPT_KEYS = ['at', 'result'];
const SUCCESS_KEYS = ['at', 'fileName', 'sizeBytes', 'sha256', 'rowCounts'];

/**
 * An instant the writer can have produced: exact UTC ISO 8601, `Z` and all. An
 * offset or a date without a zone is not what S48 says the file carries.
 */
const UTC_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;

/**
 * Instants outside this range are not plausible for a backup of this install:
 * the format would parse but the value can only be a broken clock or a hand-made
 * file. Keeping the bound fixed (instead of "not in the future") makes the oldest
 * accepted instant deterministic and testable without moving a clock; the future
 * direction is decided against the current instant and the shared tolerance.
 */
const MIN_PLAUSIBLE_YEAR = 2000;
const MAX_PLAUSIBLE_YEAR = 2100;

const SHA256_HEX = /^[0-9a-f]{64}$/;
/** A file name of the backups folder: no path, no separator, no escape upward. */
const FILE_NAME = /^[A-Za-z0-9._-]+$/;
const MAX_FILE_NAME_LENGTH = 128;
const MILLISECONDS_PER_HOUR = 3_600_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Rejects unknown fields: the format is exactly what the contract documents. */
function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

/**
 * Reads one instant and returns it canonical (`.000Z`), or `undefined` when it is
 * not an exact UTC instant or not plausible. The round trip through `Date.UTC`
 * rejects the days and hours JavaScript would silently roll over, like `02-31`.
 */
function parseInstant(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const match = UTC_INSTANT.exec(value);
  if (match === null) {
    return undefined;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const milliseconds = Number((match[7] ?? '0').padEnd(3, '0'));
  if (year < MIN_PLAUSIBLE_YEAR || year > MAX_PLAUSIBLE_YEAR) {
    return undefined;
  }
  const instant = new Date(Date.UTC(year, month - 1, day, hour, minute, second, milliseconds));
  if (
    instant.getUTCFullYear() !== year ||
    instant.getUTCMonth() !== month - 1 ||
    instant.getUTCDate() !== day ||
    instant.getUTCHours() !== hour ||
    instant.getUTCMinutes() !== minute ||
    instant.getUTCSeconds() !== second
  ) {
    return undefined;
  }
  return instant.toISOString();
}

function parseAttempt(value: unknown): BackupStatusAttempt | undefined {
  if (!isRecord(value) || !hasOnlyKeys(value, ATTEMPT_KEYS)) {
    return undefined;
  }
  const at = parseInstant(value['at']);
  const result = value['result'];
  if (at === undefined || (result !== 'ok' && result !== 'failed')) {
    return undefined;
  }
  return { at, result };
}

function parseRowCounts(value: unknown): Readonly<Record<string, number>> | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const counts: Record<string, number> = {};
  for (const [table, rows] of Object.entries(value)) {
    if (typeof rows !== 'number' || !Number.isSafeInteger(rows) || rows < 0) {
      return undefined;
    }
    counts[table] = rows;
  }
  return counts;
}

function parseSuccess(value: unknown): BackupStatusSuccess | undefined {
  if (!isRecord(value) || !hasOnlyKeys(value, SUCCESS_KEYS)) {
    return undefined;
  }
  const at = parseInstant(value['at']);
  const fileName = value['fileName'];
  const sizeBytes = value['sizeBytes'];
  const sha256 = value['sha256'];
  const rowCounts = parseRowCounts(value['rowCounts']);

  if (at === undefined || rowCounts === undefined) {
    return undefined;
  }
  if (
    typeof fileName !== 'string' ||
    fileName.length === 0 ||
    fileName.length > MAX_FILE_NAME_LENGTH ||
    !FILE_NAME.test(fileName)
  ) {
    return undefined;
  }
  if (typeof sizeBytes !== 'number' || !Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
    return undefined;
  }
  if (typeof sha256 !== 'string' || !SHA256_HEX.test(sha256)) {
    return undefined;
  }
  return { at, fileName, sizeBytes, sha256, rowCounts };
}

/** True when an instant is further ahead of `now` than the writer's tolerance. */
function isFromTheFuture(at: string, now: Date): boolean {
  return Date.parse(at) - now.getTime() > BACKUP_STATUS_FUTURE_TOLERANCE_MS;
}

function isFailureCode(value: unknown): value is BackupFailureCode {
  return BACKUP_FAILURE_CODES.some((code) => code === value);
}

/**
 * Parses the text of `status.json` (S48) against the current instant. Returns
 * `undefined` — which the caller answers as `unknown` — for anything the writer
 * did not mean to write, including an instant dated further ahead than the
 * tolerance of the backup loop and an interval past its bound.
 *
 * The three consistency rules are part of the format, not of the state:
 * a successful attempt always has the success it made and no failure code, and a
 * failed one always names its code. A file that contradicts itself is refused
 * whole rather than half-read.
 */
export function parseBackupStatusFile(text: string, now: Date): BackupStatusFile | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
  if (!isRecord(value) || !hasOnlyKeys(value, FILE_KEYS)) {
    return undefined;
  }
  if (value['schemaVersion'] !== BACKUP_STATUS_SCHEMA_VERSION) {
    return undefined;
  }
  const intervalHours = value['intervalHours'];
  if (
    typeof intervalHours !== 'number' ||
    !Number.isFinite(intervalHours) ||
    intervalHours <= 0 ||
    intervalHours > MAX_BACKUP_INTERVAL_HOURS
  ) {
    return undefined;
  }
  const lastAttempt = parseAttempt(value['lastAttempt']);
  if (lastAttempt === undefined) {
    return undefined;
  }
  const rawSuccess = value['lastSuccess'];
  const lastSuccess = rawSuccess === null ? null : parseSuccess(rawSuccess);
  if (lastSuccess === undefined) {
    return undefined;
  }
  // A file from the future is refused whole: with it the last success would look
  // fresh forever, and half-reading it would invent a backup that does not exist.
  if (
    isFromTheFuture(lastAttempt.at, now) ||
    (lastSuccess !== null && isFromTheFuture(lastSuccess.at, now))
  ) {
    return undefined;
  }
  const rawFailureCode = value['failureCode'];
  if (rawFailureCode !== null && !isFailureCode(rawFailureCode)) {
    return undefined;
  }
  const failureCode = rawFailureCode === null ? null : rawFailureCode;

  if (lastAttempt.result === 'ok') {
    // A successful attempt made a valid backup and has no reason to report.
    if (failureCode !== null || lastSuccess === null) {
      return undefined;
    }
  } else if (failureCode === null) {
    return undefined;
  }

  return {
    schemaVersion: BACKUP_STATUS_SCHEMA_VERSION,
    intervalHours,
    lastAttempt,
    lastSuccess,
    failureCode,
  };
}

/**
 * `stale` is "older than twice the interval" (S51), not "twice the interval or
 * more": exactly at the limit the newest success is still fresh.
 */
export function isBackupStale(lastSuccessAt: string, intervalHours: number, now: Date): boolean {
  const successAt = Date.parse(lastSuccessAt);
  const limitMs = intervalHours * MILLISECONDS_PER_HOUR * BACKUP_STALE_INTERVAL_MULTIPLIER;
  return now.getTime() - successAt > limitMs;
}

/**
 * One state out of the parsed file (S51): `unknown` without a file, `never`
 * without a success, `stale` past twice the interval, `failed` for a failed last
 * attempt and `ok` otherwise. The last success fields are reported in every state
 * that has one, so a failed attempt keeps saying which backup really exists.
 */
export function describeBackupStatus(
  file: BackupStatusFile | undefined,
  now: Date,
): BackupStatusResponse {
  if (file === undefined) {
    return {
      state: 'unknown',
      lastAttemptAt: null,
      lastSuccessAt: null,
      sizeBytes: null,
      failureCode: null,
    };
  }

  const lastAttemptAt = file.lastAttempt.at;
  const failureCode = file.failureCode;
  if (file.lastSuccess === null) {
    return {
      state: 'never',
      lastAttemptAt,
      lastSuccessAt: null,
      sizeBytes: null,
      failureCode,
    };
  }

  const { at: lastSuccessAt, sizeBytes } = file.lastSuccess;
  if (isBackupStale(lastSuccessAt, file.intervalHours, now)) {
    return { state: 'stale', lastAttemptAt, lastSuccessAt, sizeBytes, failureCode };
  }
  return {
    state: file.lastAttempt.result === 'failed' ? 'failed' : 'ok',
    lastAttemptAt,
    lastSuccessAt,
    sizeBytes,
    failureCode,
  };
}
