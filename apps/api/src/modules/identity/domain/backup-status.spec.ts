import { describe, expect, it } from 'vitest';
import type { BackupStatusFile } from '@mipyme-os/contracts';
import {
  BACKUP_STATUS_FUTURE_TOLERANCE_MS,
  MAX_BACKUP_INTERVAL_HOURS,
  describeBackupStatus,
  parseBackupStatusFile,
} from './backup-status';

/**
 * The strict reader of `status.json` (S48, S51) and the state it derives.
 *
 * Everything here is pure: a string in, a parsed file or `undefined` out, and a
 * parsed file plus "now" in, one of the five states out. The rule the file's own
 * contract states is "the reader answers `unknown` for anything else", so the
 * cases below are the whole point of the module: a file the writer did not mean
 * to write never turns into a smaller lie, and a wrong shape never reaches the
 * panel.
 *
 * `unknown` is also what a missing or unreadable file means, and that case does
 * not live here: the adapter hands `undefined` for it.
 */
const NOW = new Date('2026-12-03T12:00:00.000Z');
const SHA256 = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08';

interface RawAttempt {
  readonly at: unknown;
  readonly result: unknown;
  readonly [extra: string]: unknown;
}

interface RawSuccess {
  readonly at: unknown;
  readonly fileName: unknown;
  readonly sizeBytes: unknown;
  readonly sha256: unknown;
  readonly rowCounts: unknown;
  readonly [extra: string]: unknown;
}

interface RawFile {
  readonly schemaVersion: unknown;
  readonly intervalHours: unknown;
  readonly lastAttempt: unknown;
  readonly lastSuccess: unknown;
  readonly failureCode: unknown;
  readonly [extra: string]: unknown;
}

function attempt(overrides: Partial<RawAttempt> = {}): RawAttempt {
  return { at: '2026-12-03T03:00:00Z', result: 'ok', ...overrides };
}

function success(overrides: Partial<RawSuccess> = {}): RawSuccess {
  return {
    at: '2026-12-02T03:00:00Z',
    fileName: 'mipyme-20261202T030000Z.dump',
    sizeBytes: 1_048_576,
    sha256: SHA256,
    rowCounts: { business: 1, identity_user: 4 },
    ...overrides,
  };
}

/** A file a correct writer (S48) could have written. */
function rawFile(overrides: Partial<RawFile> = {}): RawFile {
  return {
    schemaVersion: 1,
    intervalHours: 24,
    lastAttempt: attempt(),
    lastSuccess: success(),
    failureCode: null,
    ...overrides,
  };
}

function parse(overrides: Partial<RawFile> = {}): BackupStatusFile | undefined {
  return parseBackupStatusFile(JSON.stringify(rawFile(overrides)), NOW);
}

/** A parsed file with the shape of the contract, for the state tests. */
function parsedFile(overrides: Partial<BackupStatusFile> = {}): BackupStatusFile {
  return {
    schemaVersion: 1,
    intervalHours: 24,
    lastAttempt: { at: '2026-12-03T03:00:00.000Z', result: 'ok' },
    lastSuccess: {
      at: '2026-12-02T03:00:00.000Z',
      fileName: 'mipyme-20261202T030000Z.dump',
      sizeBytes: 1_048_576,
      sha256: SHA256,
      rowCounts: { business: 1 },
    },
    failureCode: null,
    ...overrides,
  };
}

describe('parseBackupStatusFile accepts exactly the documented file (S48)', () => {
  it('reads the five fields of the contract and canonicalizes the instants', () => {
    expect(parse()).toEqual({
      schemaVersion: 1,
      intervalHours: 24,
      lastAttempt: { at: '2026-12-03T03:00:00.000Z', result: 'ok' },
      lastSuccess: {
        at: '2026-12-02T03:00:00.000Z',
        fileName: 'mipyme-20261202T030000Z.dump',
        sizeBytes: 1_048_576,
        sha256: SHA256,
        rowCounts: { business: 1, identity_user: 4 },
      },
      failureCode: null,
    });
  });

  it('keeps a failed attempt with its code and the untouched last success (S48)', () => {
    const file = parse({
      lastAttempt: attempt({ at: '2026-12-03T03:00:00.250Z', result: 'failed' }),
      failureCode: 'database_unreachable',
    });

    expect(file?.lastAttempt).toEqual({
      at: '2026-12-03T03:00:00.250Z',
      result: 'failed',
    });
    expect(file?.lastSuccess?.at).toBe('2026-12-02T03:00:00.000Z');
    expect(file?.failureCode).toBe('database_unreachable');
  });

  it('reads the first attempt of an install: no success yet', () => {
    const file = parse({
      lastAttempt: attempt({ result: 'failed' }),
      lastSuccess: null,
      failureCode: 'dir_not_writable',
    });

    expect(file?.lastSuccess).toBeNull();
    expect(file?.failureCode).toBe('dir_not_writable');
  });

  it('reads every failure code of the closed set', () => {
    for (const failureCode of [
      'dir_not_writable',
      'database_unreachable',
      'dump_failed',
      'verify_failed',
      'disk_full',
      'unexpected',
    ]) {
      expect(
        parse({ lastAttempt: attempt({ result: 'failed' }), failureCode })?.failureCode,
        failureCode,
      ).toBe(failureCode);
    }
  });
});

describe('parseBackupStatusFile answers undefined instead of guessing (S51)', () => {
  it('rejects anything that is not JSON', () => {
    for (const text of ['', '   ', 'no soy json', '{"schemaVersion": 1,', "['1']"]) {
      expect(parseBackupStatusFile(text, NOW), text).toBeUndefined();
    }
  });

  it('rejects JSON that is not a plain object', () => {
    for (const text of ['null', '[]', '"status"', '42', 'true']) {
      expect(parseBackupStatusFile(text, NOW), text).toBeUndefined();
    }
  });

  it('rejects a missing field, a null attempt and an extra top-level field', () => {
    const missing: Record<string, unknown> = rawFile();
    delete missing['failureCode'];
    expect(parseBackupStatusFile(JSON.stringify(missing), NOW)).toBeUndefined();

    expect(parse({ lastAttempt: null })).toBeUndefined();
    expect(parse({ schemaVersion: undefined })).toBeUndefined();
    expect(parse({ unexpected: 'field' })).toBeUndefined();
  });

  it('rejects another schema version and a schema version of the wrong type', () => {
    expect(parse({ schemaVersion: 2 })).toBeUndefined();
    expect(parse({ schemaVersion: '1' })).toBeUndefined();
  });

  it('rejects an interval that cannot decide staleness', () => {
    for (const intervalHours of [0, -24, '24', null, true]) {
      expect(parse({ intervalHours }), String(intervalHours)).toBeUndefined();
    }
  });

  it('rejects a wrong type or an extra field inside the last attempt', () => {
    expect(parse({ lastAttempt: attempt({ at: 'ayer' }) })).toBeUndefined();
    expect(parse({ lastAttempt: attempt({ at: 3 }) })).toBeUndefined();
    expect(parse({ lastAttempt: attempt({ result: 'maybe' }) })).toBeUndefined();
    expect(parse({ lastAttempt: attempt({ result: null }) })).toBeUndefined();
    const extra = { ...attempt(), extra: 1 };
    expect(parse({ lastAttempt: extra })).toBeUndefined();
  });

  it('rejects a wrong type or an extra field inside the last success', () => {
    expect(parse({ lastSuccess: success({ sizeBytes: -1 }) })).toBeUndefined();
    expect(parse({ lastSuccess: success({ sizeBytes: 1.5 }) })).toBeUndefined();
    expect(parse({ lastSuccess: success({ sizeBytes: '1048576' }) })).toBeUndefined();
    expect(parse({ lastSuccess: success({ sha256: 'abc' }) })).toBeUndefined();
    expect(parse({ lastSuccess: success({ sha256: SHA256.toUpperCase() }) })).toBeUndefined();
    expect(parse({ lastSuccess: success({ fileName: '' }) })).toBeUndefined();
    expect(parse({ lastSuccess: success({ fileName: 'sub/status.dump' }) })).toBeUndefined();
    expect(parse({ lastSuccess: success({ fileName: '../fuera.dump' }) })).toBeUndefined();
    expect(parse({ lastSuccess: success({ fileName: 7 }) })).toBeUndefined();
    expect(parse({ lastSuccess: success({ rowCounts: [] }) })).toBeUndefined();
    expect(parse({ lastSuccess: success({ rowCounts: 'business: 1' }) })).toBeUndefined();
    expect(parse({ lastSuccess: success({ rowCounts: { business: -1 } }) })).toBeUndefined();
    expect(parse({ lastSuccess: success({ rowCounts: { business: 1.5 } }) })).toBeUndefined();
    expect(parse({ lastSuccess: success({ rowCounts: { business: '1' } }) })).toBeUndefined();
    const extra = { ...success(), extra: 1 };
    expect(parse({ lastSuccess: extra })).toBeUndefined();
    expect(parse({ lastSuccess: 'mipyme-20261202T030000Z.dump' })).toBeUndefined();
  });

  it('rejects an instant that is not an exact UTC ISO 8601 instant', () => {
    for (const at of [
      '2026-02-31T00:00:00Z',
      '2026-12-03T25:00:00Z',
      '2026-12-03T03:00:00',
      '2026-12-03 03:00:00Z',
      '2026-12-03T03:00:00+00:00',
      '03/12/2026',
      'ahora',
      '',
    ]) {
      expect(parse({ lastAttempt: attempt({ at }) }), at).toBeUndefined();
    }
  });

  it('rejects an instant no backup service could have written', () => {
    for (const at of ['1999-12-31T23:59:59Z', '2101-01-01T00:00:00Z', '0001-01-01T00:00:00Z']) {
      expect(parse({ lastAttempt: attempt({ at }) }), at).toBeUndefined();
    }
  });

  it('rejects a success instant outside the plausible range too', () => {
    expect(parse({ lastSuccess: success({ at: '1969-07-20T20:17:40Z' }) })).toBeUndefined();
    expect(parse({ lastSuccess: success({ at: '2999-01-01T00:00:00Z' }) })).toBeUndefined();
  });

  it('rejects a failure code outside the closed set of S48', () => {
    expect(
      parse({ lastAttempt: attempt({ result: 'failed' }), failureCode: 'boom' }),
    ).toBeUndefined();
    expect(
      parse({ lastAttempt: attempt({ result: 'failed' }), failureCode: null }),
    ).toBeUndefined();
    expect(parse({ lastAttempt: attempt({ result: 'failed' }) })).toBeUndefined();
  });

  it('rejects an attempt and a failure code that contradict each other', () => {
    // The writer never puts a code on a successful attempt (S48)…
    expect(parse({ failureCode: 'dump_failed' })).toBeUndefined();
    // …and never reports an attempt that worked without the success it made.
    expect(parse({ lastSuccess: null })).toBeUndefined();
  });
});

describe('parseBackupStatusFile refuses a file from the future and an unbounded interval (S45, S51)', () => {
  /** The instant the writer's own tolerance ends, computed from the test clock. */
  function fromNow(offsetMs: number): string {
    return new Date(NOW.getTime() + offsetMs).toISOString();
  }

  it('keeps the tolerance of the writer: ten minutes, the same both sides use', () => {
    // The backup loop refuses a dump file dated further ahead than this, so the
    // reader refuses a status instant dated further ahead too (shared invariant).
    expect(BACKUP_STATUS_FUTURE_TOLERANCE_MS).toBe(600_000);
    expect(MAX_BACKUP_INTERVAL_HOURS).toBe(8784);
  });

  it('reads an instant exactly at the tolerance and refuses one a millisecond past it', () => {
    const inside = fromNow(BACKUP_STATUS_FUTURE_TOLERANCE_MS);
    const past = fromNow(BACKUP_STATUS_FUTURE_TOLERANCE_MS + 1);

    expect(parse({ lastAttempt: attempt({ at: inside }) })?.lastAttempt.at).toBe(inside);
    expect(parse({ lastSuccess: success({ at: inside }) })?.lastSuccess?.at).toBe(inside);
    expect(parse({ lastAttempt: attempt({ at: past }) })).toBeUndefined();
    expect(parse({ lastSuccess: success({ at: past }) })).toBeUndefined();
  });

  it('answers unknown instead of inventing a success from the future (S51)', () => {
    const file = parse({ lastSuccess: success({ at: fromNow(11 * 60_000) }) });

    expect(file).toBeUndefined();
    expect(describeBackupStatus(file, NOW)).toEqual({
      state: 'unknown',
      lastAttemptAt: null,
      lastSuccessAt: null,
      sizeBytes: null,
      failureCode: null,
    });
  });

  it('refuses a last attempt from the future, also far ahead and into the next century', () => {
    for (const at of [fromNow(11 * 60_000), '2027-01-01T00:00:00Z', '2100-12-31T23:59:59Z']) {
      expect(parse({ lastAttempt: attempt({ at }) }), at).toBeUndefined();
    }
  });

  it('bounds intervalHours to a year of days so staleness stays decidable', () => {
    expect(parse({ intervalHours: MAX_BACKUP_INTERVAL_HOURS })?.intervalHours).toBe(8784);

    for (const intervalHours of [MAX_BACKUP_INTERVAL_HOURS + 1, 100_000, Number.MAX_SAFE_INTEGER]) {
      expect(parse({ intervalHours }), String(intervalHours)).toBeUndefined();
    }
  });

  it('keeps an interval at the bound out of stale, so the bound is a plausibility rule', () => {
    // A year of days is not a sane interval, but it parses, and the state is still
    // decided by the rule of S51; what the bound refuses is an undecidable one.
    const file = parse({ intervalHours: MAX_BACKUP_INTERVAL_HOURS });

    expect(describeBackupStatus(file, NOW).state).toBe('ok');
  });
});

describe('describeBackupStatus answers one of the five states (S51)', () => {
  it('answers unknown with every field null when there is no readable file', () => {
    expect(describeBackupStatus(undefined, NOW)).toEqual({
      state: 'unknown',
      lastAttemptAt: null,
      lastSuccessAt: null,
      sizeBytes: null,
      failureCode: null,
    });
  });

  it('answers never while no successful backup exists, keeping the failed attempt', () => {
    const file = parsedFile({
      lastAttempt: { at: '2026-12-03T03:00:00.000Z', result: 'failed' },
      lastSuccess: null,
      failureCode: 'database_unreachable',
    });

    expect(describeBackupStatus(file, NOW)).toEqual({
      state: 'never',
      lastAttemptAt: '2026-12-03T03:00:00.000Z',
      lastSuccessAt: null,
      sizeBytes: null,
      failureCode: 'database_unreachable',
    });
  });

  it('answers ok when the newest success is inside twice the interval', () => {
    expect(describeBackupStatus(parsedFile(), NOW)).toEqual({
      state: 'ok',
      lastAttemptAt: '2026-12-03T03:00:00.000Z',
      lastSuccessAt: '2026-12-02T03:00:00.000Z',
      sizeBytes: 1_048_576,
      failureCode: null,
    });
  });

  it('answers failed for a failed last attempt that is not stale', () => {
    const file = parsedFile({
      lastAttempt: { at: '2026-12-03T03:00:00.000Z', result: 'failed' },
      failureCode: 'disk_full',
    });

    expect(describeBackupStatus(file, NOW)).toEqual({
      state: 'failed',
      lastAttemptAt: '2026-12-03T03:00:00.000Z',
      lastSuccessAt: '2026-12-02T03:00:00.000Z',
      sizeBytes: 1_048_576,
      failureCode: 'disk_full',
    });
  });

  it('answers stale the moment the newest success passes twice the interval', () => {
    // 24 h interval: exactly 48 h is not stale yet, one millisecond more is.
    const boundary = new Date(NOW.getTime() - 48 * 3_600_000).toISOString();
    const justOver = new Date(NOW.getTime() - 48 * 3_600_000 - 1).toISOString();

    expect(
      describeBackupStatus(
        parsedFile({ lastSuccess: { ...parsedFile().lastSuccess!, at: boundary } }),
        NOW,
      ).state,
    ).toBe('ok');
    expect(
      describeBackupStatus(
        parsedFile({ lastSuccess: { ...parsedFile().lastSuccess!, at: justOver } }),
        NOW,
      ).state,
    ).toBe('stale');
  });

  it('answers stale over failed, because the growing gap is the graver fact (S51)', () => {
    const file = parsedFile({
      lastAttempt: { at: '2026-12-03T11:00:00.000Z', result: 'failed' },
      lastSuccess: { ...parsedFile().lastSuccess!, at: '2026-12-01T00:00:00.000Z' },
      failureCode: 'verify_failed',
    });

    expect(describeBackupStatus(file, NOW)).toEqual({
      state: 'stale',
      lastAttemptAt: '2026-12-03T11:00:00.000Z',
      lastSuccessAt: '2026-12-01T00:00:00.000Z',
      sizeBytes: 1_048_576,
      failureCode: 'verify_failed',
    });
  });

  it('takes the interval from the file, not from a fixed default (S48, S51)', () => {
    // A two hour interval doubles to four: five hours old is already stale, even
    // though the 24 h default would call it fresh.
    const file = parsedFile({
      intervalHours: 2,
      lastSuccess: { ...parsedFile().lastSuccess!, at: '2026-12-03T07:00:00.000Z' },
    });

    expect(describeBackupStatus(file, NOW).state).toBe('stale');
    expect(describeBackupStatus({ ...file, intervalHours: 24 }, NOW).state).toBe('ok');
  });
});
