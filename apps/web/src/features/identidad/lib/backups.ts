/**
 * What the backups screen of S52 derives from the S51 answer.
 *
 * The API answers a state and two instants; the screen is what turns them into
 * what a person reads: the instant in their own time zone and the size in plain
 * units. Nothing here decides a state — that is the API's job — and nothing
 * here shows a file name, a checksum or a driver message.
 */

/** The instant in the browser's time zone. `timeZone` exists so a test can prove the conversion. */
export function formatBackupInstant(iso: string, timeZone?: string): string {
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat('es', {
    dateStyle: 'short',
    timeStyle: 'short',
    ...(timeZone === undefined ? {} : { timeZone }),
  }).format(instant);
}

const SIZE_UNITS = ['bytes', 'kB', 'MB', 'GB', 'TB'] as const;

/**
 * Size of the newest backup in the units a person recognises, with at most one
 * decimal: a backup is read to know whether it looks complete, not to compare
 * exact bytes.
 */
export function formatBackupSize(bytes: number): string {
  let value = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  let unit = 0;
  while (value >= 1024 && unit < SIZE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const amount = new Intl.NumberFormat('es', {
    maximumFractionDigits: unit === 0 ? 0 : 1,
  }).format(value);
  return `${amount} ${SIZE_UNITS[unit]}`;
}
