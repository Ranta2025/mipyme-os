import { describe, expect, it } from 'vitest';
import {
  API_V1_BASE_PATH,
  BACKUP_FAILURE_CODES,
  BACKUP_STALE_INTERVAL_MULTIPLIER,
  BACKUP_STATES,
  BACKUP_STATUS_API_PATH,
  BACKUP_STATUS_DEFAULT_FILE_PATH,
  BACKUP_STATUS_FILE_ENV,
  BACKUP_STATUS_FILE_NAME,
  BACKUP_STATUS_SCHEMA_VERSION,
  type BackupStatusFile,
} from './index.js';

/**
 * Backups contracts of S48 and S51. Three writers use them at once: the backup
 * service writes `status.json`, the API reads it strictly and the panel renders
 * the answer. The closed sets below are the handoff, so a renamed state or a
 * missing failure code is a contract bug, not a typo.
 */

describe('backup status states (S51)', () => {
  it('names the five states the endpoint can answer, and no other', () => {
    expect([...BACKUP_STATES]).toEqual(['never', 'ok', 'stale', 'failed', 'unknown']);
  });

  it('calls a backup stale at twice the interval of the service (S51)', () => {
    expect(BACKUP_STALE_INTERVAL_MULTIPLIER).toBe(2);
  });
});

describe('backup failure codes (S48)', () => {
  it('names the fixed set of codes, with no free text able to reach a client', () => {
    expect([...BACKUP_FAILURE_CODES]).toEqual([
      'dir_not_writable',
      'database_unreachable',
      'dump_failed',
      'verify_failed',
      'disk_full',
      'unexpected',
    ]);
  });
});

describe('status file location (S48, S51)', () => {
  it('reads the file the service writes, from BACKUP_STATUS_PATH', () => {
    expect(BACKUP_STATUS_FILE_ENV).toBe('BACKUP_STATUS_PATH');
    expect(BACKUP_STATUS_FILE_NAME).toBe('status.json');
    expect(BACKUP_STATUS_DEFAULT_FILE_PATH).toBe('/backup-status/status.json');
  });

  it('exposes the read-only status endpoint under the versioned base path', () => {
    expect(BACKUP_STATUS_API_PATH).toBe(`${API_V1_BASE_PATH}/backups/status`);
  });
});

describe('status.json format (S48)', () => {
  it('keeps the schema version the reader validates', () => {
    expect(BACKUP_STATUS_SCHEMA_VERSION).toBe(1);
  });

  it('keeps the last-success fields of a failed attempt', () => {
    // A failed attempt only changes `lastAttempt` and `failureCode`: the
    // screen still shows the newest backup that actually exists (S48).
    const failed = {
      schemaVersion: BACKUP_STATUS_SCHEMA_VERSION,
      intervalHours: 24,
      lastAttempt: { at: '2026-12-03T03:00:00Z', result: 'failed' },
      lastSuccess: {
        at: '2026-12-02T03:00:00Z',
        fileName: 'mipyme-20261202T030000Z.dump',
        sizeBytes: 1048576,
        sha256: 'a'.repeat(64),
        rowCounts: { business: 1, identity_user: 4, identity_audit_log: 128 },
      },
      failureCode: 'database_unreachable',
    } satisfies BackupStatusFile;

    expect(failed.lastSuccess.at).toBe('2026-12-02T03:00:00Z');
    expect(failed.lastAttempt).toEqual({ at: '2026-12-03T03:00:00Z', result: 'failed' });
    expect(failed.failureCode).toBe('database_unreachable');
  });

  it('has no success fields before the first successful backup', () => {
    // `never` in the API: one attempt failed and nothing valid exists yet.
    const firstAttemptFailed = {
      schemaVersion: BACKUP_STATUS_SCHEMA_VERSION,
      intervalHours: 24,
      lastAttempt: { at: '2026-12-03T03:00:00Z', result: 'failed' },
      lastSuccess: null,
      failureCode: 'dir_not_writable',
    } satisfies BackupStatusFile;

    expect(firstAttemptFailed.lastSuccess).toBeNull();
  });

  it('documents exactly these field names and types', () => {
    // The shape T19 writes and T20 reads: a field added or renamed here breaks
    // both, so the file names are part of the contract and not an internal detail.
    const written = {
      schemaVersion: BACKUP_STATUS_SCHEMA_VERSION,
      intervalHours: 24,
      lastAttempt: { at: '2026-12-03T03:00:00Z', result: 'ok' },
      lastSuccess: {
        at: '2026-12-03T03:00:00Z',
        fileName: 'mipyme-20261203T030000Z.dump',
        sizeBytes: 1048576,
        sha256: 'a'.repeat(64),
        rowCounts: { identity_user: 4 },
      },
      failureCode: null,
    } satisfies BackupStatusFile;

    const parsed = JSON.parse(JSON.stringify(written)) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual([
      'failureCode',
      'intervalHours',
      'lastAttempt',
      'lastSuccess',
      'schemaVersion',
    ]);
    expect(Object.keys(parsed['lastAttempt'] as object).sort()).toEqual(['at', 'result']);
    expect(Object.keys(parsed['lastSuccess'] as object).sort()).toEqual([
      'at',
      'fileName',
      'rowCounts',
      'sha256',
      'sizeBytes',
    ]);
  });
});
