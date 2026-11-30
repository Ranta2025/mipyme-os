import { describe, expect, it } from 'vitest';
import { InMemoryLoginAdmission } from './in-memory-login-admission';

/**
 * S23: the admission slots of the login and own-password paths.
 *
 * The database holds the limit; these slots hold only the attempts of this
 * process that are verifying a password right now. The tests pin the three rules
 * the use cases rely on: both buckets are spent, the budget is per pair, and a
 * release frees the slot exactly once.
 */
const ANA = { username: 'ana', address: '10.0.0.5' };

describe('InMemoryLoginAdmission (S23)', () => {
  it('hands out as many slots as the budget leaves and refuses the next one', () => {
    const admission = new InMemoryLoginAdmission();

    expect(admission.reserve(ANA, 2)).toBeDefined();
    expect(admission.reserve(ANA, 2)).toBeDefined();
    expect(admission.inFlight(ANA)).toBe(2);
    expect(admission.reserve(ANA, 2)).toBeUndefined();
    // The bucket is shared, not a counter of the whole process.
    expect(admission.reserve({ username: 'beto', address: ANA.address }, 2)).toBeUndefined();
    expect(admission.inFlight({ username: 'beto', address: ANA.address })).toBe(2);
  });

  it('keeps the buckets of different usernames and addresses independent', () => {
    const admission = new InMemoryLoginAdmission();

    expect(admission.reserve(ANA, 1)).toBeDefined();
    expect(admission.reserve({ username: 'beto', address: '10.0.0.6' }, 1)).toBeDefined();
    expect(admission.inFlight({ username: 'beto', address: '10.0.0.6' })).toBe(1);
  });

  it('frees the slot on release, and only once', () => {
    const admission = new InMemoryLoginAdmission();
    const slot = admission.reserve(ANA, 1);
    expect(slot).toBeDefined();

    slot?.release();
    expect(admission.inFlight(ANA)).toBe(0);
    // A double release must not free a slot another attempt is holding.
    expect(admission.reserve(ANA, 2)).toBeDefined();
    slot?.release();
    expect(admission.inFlight(ANA)).toBe(1);
  });

  it('refuses every slot when the budget is already spent', () => {
    const admission = new InMemoryLoginAdmission();

    expect(admission.reserve(ANA, 0)).toBeUndefined();
    expect(admission.inFlight(ANA)).toBe(0);
  });
});

describe('InMemoryLoginAdmission exhausted windows (S23)', () => {
  const NOW = new Date('2026-01-01T00:00:00.000Z');
  const UNTIL = new Date(NOW.getTime() + 60_000);
  const AFTER = new Date(UNTIL.getTime() + 1);

  it('remembers a username window until the instant it clears', () => {
    const admission = new InMemoryLoginAdmission();
    expect(admission.isWindowExhausted(ANA, NOW)).toBe(false);

    admission.markWindowExhausted({ kind: 'username', username: ANA.username }, UNTIL);

    // Every address of that username, and no other username (S3).
    expect(admission.isWindowExhausted(ANA, NOW)).toBe(true);
    expect(admission.isWindowExhausted({ username: ANA.username, address: '10.0.0.6' }, NOW)).toBe(
      true,
    );
    expect(admission.isWindowExhausted({ username: 'beto', address: ANA.address }, NOW)).toBe(
      false,
    );
    // At the instant the window clears the mark is gone, so the next attempt
    // counts again instead of refusing for ever.
    expect(admission.isWindowExhausted(ANA, UNTIL)).toBe(false);
    expect(admission.isWindowExhausted(ANA, AFTER)).toBe(false);
  });

  it('remembers an address window without closing the usernames that used it', () => {
    const admission = new InMemoryLoginAdmission();

    admission.markWindowExhausted({ kind: 'address', address: ANA.address }, UNTIL);

    expect(admission.isWindowExhausted({ username: 'beto', address: ANA.address }, NOW)).toBe(true);
    // The username that failed once from that address keeps its own window: the
    // count of the database for another address is below the limit (S3, S23).
    expect(admission.isWindowExhausted({ username: ANA.username, address: '10.0.0.6' }, NOW)).toBe(
      false,
    );
  });

  it('remembers one exact pair without closing the buckets around it', () => {
    const admission = new InMemoryLoginAdmission();

    admission.markWindowExhausted(
      { kind: 'pair', username: ANA.username, address: ANA.address },
      UNTIL,
    );

    expect(admission.isWindowExhausted(ANA, NOW)).toBe(true);
    expect(admission.isWindowExhausted({ username: ANA.username, address: '10.0.0.6' }, NOW)).toBe(
      false,
    );
    expect(admission.isWindowExhausted({ username: 'beto', address: ANA.address }, NOW)).toBe(
      false,
    );
  });

  it('keeps only the latest instant of a window', () => {
    const admission = new InMemoryLoginAdmission();
    admission.markWindowExhausted({ kind: 'username', username: ANA.username }, UNTIL);
    admission.markWindowExhausted(
      { kind: 'username', username: ANA.username },
      new Date(UNTIL.getTime() + 30_000),
    );
    admission.markWindowExhausted({ kind: 'username', username: ANA.username }, NOW);

    expect(admission.isWindowExhausted(ANA, new Date(UNTIL.getTime() + 1))).toBe(true);
  });

  it('does not mark the windows of another username and another address', () => {
    const admission = new InMemoryLoginAdmission();
    admission.markWindowExhausted({ kind: 'username', username: ANA.username }, UNTIL);
    admission.markWindowExhausted({ kind: 'address', address: ANA.address }, UNTIL);

    expect(admission.isWindowExhausted({ username: 'beto', address: '10.0.0.6' }, NOW)).toBe(false);
  });

  it('does not touch the slots: a mark is not an attempt in flight', () => {
    const admission = new InMemoryLoginAdmission();
    admission.markWindowExhausted(
      { kind: 'pair', username: ANA.username, address: ANA.address },
      UNTIL,
    );

    expect(admission.inFlight(ANA)).toBe(0);
    expect(admission.reserve(ANA, 1)).toBeDefined();
  });
});
