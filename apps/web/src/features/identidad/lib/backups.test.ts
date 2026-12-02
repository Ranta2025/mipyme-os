import { BACKUP_FAILURE_CODES, BACKUP_STATES, type BackupFailureCode } from '@mipyme-os/contracts';
import { describe, expect, it } from 'vitest';
import {
  BACKUP_FAILURE_REASONS,
  BACKUP_STATE_BODIES,
  BACKUP_STATE_LABELS,
  BACKUP_STATE_TITLES,
  BACKUP_WHAT_TO_CHECK,
  BACKUPS_LAST_SUCCESS_LABEL,
  BACKUPS_NEVER_LAST_SUCCESS,
  BACKUPS_RESTORE_NOTE,
  BACKUPS_UNKNOWN_LAST_SUCCESS,
  BACKUPS_WHAT_TO_CHECK_LABEL,
} from './copy';
import { formatBackupInstant, formatBackupSize } from './backups';

/**
 * What the backups screen of S52 derives from the S51 answer: the instants, the
 * size and the plain Spanish of the five states. Nothing here may leak the
 * jargon of the service (file names, dump format, checksums), because the person
 * reading it is the owner of a small business, not an operator.
 */

const JARGON = /docker|contenedor|status\.json|pg_dump|sha256|\.dump\b|JSON|stack trace/i;

describe('backup instants and sizes (S52)', () => {
  it('shows the instant in the given zone, never the raw ISO string', () => {
    const iso = '2026-12-03T03:00:00.000Z';

    expect(formatBackupInstant(iso, 'UTC')).toContain('3:00');
    // The browser zone is what the screen uses; the zone parameter proves the
    // conversion happens instead of printing the instant as it arrived.
    expect(formatBackupInstant(iso, 'Asia/Tokyo')).toContain('12:00');
    expect(formatBackupInstant(iso, 'UTC')).not.toContain(iso);
  });

  it('keeps an instant it cannot parse instead of inventing a date', () => {
    expect(formatBackupInstant('no-es-una-fecha', 'UTC')).toBe('no-es-una-fecha');
  });

  it('shows the size in plain units', () => {
    expect(formatBackupSize(512)).toBe('512 bytes');
    expect(formatBackupSize(1024)).toBe('1 kB');
    expect(formatBackupSize(15_728_640)).toBe('15 MB');
    expect(formatBackupSize(1024 ** 3)).toBe('1 GB');
  });
});

describe('backup copy of S52', () => {
  it('names and explains every state of the contract, in Spanish', () => {
    for (const state of BACKUP_STATES) {
      expect(BACKUP_STATE_LABELS[state].trim()).not.toBe('');
      expect(BACKUP_STATE_TITLES[state].trim()).not.toBe('');
      expect(BACKUP_STATE_BODIES[state].trim()).not.toBe('');
    }
    // No two states share a title: the screen would describe two facts alike.
    const titles = BACKUP_STATES.map((state) => BACKUP_STATE_TITLES[state]);
    expect(new Set(titles).size).toBe(titles.length);
  });

  it('explains every failure code the service can record (S48)', () => {
    for (const code of BACKUP_FAILURE_CODES) {
      expect(BACKUP_FAILURE_REASONS[code].trim()).not.toBe('');
    }
    expect(Object.keys(BACKUP_FAILURE_REASONS).sort()).toEqual([...BACKUP_FAILURE_CODES].sort());
  });

  it('says what to check, without jargon, for every state that needs it', () => {
    for (const state of ['never', 'stale', 'failed', 'unknown'] as const) {
      const check = BACKUP_WHAT_TO_CHECK[state];
      // The three plain things the owner can look at (S52): the folder, the
      // disk and the service that takes the backups.
      expect(check).toMatch(/carpeta/);
      expect(check).toMatch(/disco/);
      expect(check).toMatch(/servicio de respaldos/);
      expect(check).not.toMatch(JARGON);
    }
  });

  it('never promises a restore button and points at the offline procedure (S49)', () => {
    expect(BACKUPS_RESTORE_NOTE).toMatch(/README/);
    expect(BACKUPS_RESTORE_NOTE).not.toMatch(/restaurar desde el panel/i);
    expect(BACKUPS_LAST_SUCCESS_LABEL).toBe('Último respaldo correcto');
    expect(BACKUPS_NEVER_LAST_SUCCESS).toMatch(/todavía no/i);
    // `unknown` never claims there is no copy: the panel simply does not know.
    expect(BACKUPS_UNKNOWN_LAST_SUCCESS).not.toMatch(/todavía no/i);
    expect(BACKUPS_UNKNOWN_LAST_SUCCESS).not.toBe(BACKUPS_NEVER_LAST_SUCCESS);
    expect(BACKUPS_WHAT_TO_CHECK_LABEL).toBe('Qué revisar');
  });

  it('keeps a reason for every code and no free text', () => {
    const reasons: Record<BackupFailureCode, string> = { ...BACKUP_FAILURE_REASONS };
    for (const reason of Object.values(reasons)) {
      expect(reason).not.toMatch(JARGON);
    }
  });
});
