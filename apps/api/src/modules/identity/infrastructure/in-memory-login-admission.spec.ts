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
    expect(
      admission.reserve({ username: 'beto', address: '10.0.0.6' }, 1),
    ).toBeDefined();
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
