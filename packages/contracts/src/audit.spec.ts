import { describe, expect, it } from 'vitest';
import {
  AUDIT_EVENTS_HIDDEN_BY_DEFAULT,
  AUDIT_PAGE_DEFAULT_LIMIT,
  AUDIT_PAGE_MAX_LIMIT,
  IDENTITY_AUDIT_EVENTS,
} from './index.js';

/**
 * The audit trail of S40 and S41, as the screen reads it: the closed set of event
 * names, the page limits and the one event the list hides unless it is asked for.
 */

describe('audit contracts (S40, S41)', () => {
  it('names every event the trail can store, the branch ones of S38 included', () => {
    expect([...IDENTITY_AUDIT_EVENTS]).toEqual([
      'setup',
      'login_succeeded',
      'login_failed',
      'logout',
      'user_created',
      'user_name_changed',
      'user_role_changed',
      'user_deactivated',
      'user_reactivated',
      'user_password_reset',
      'own_password_changed',
      'password_change_failed',
      'attempt_throttled',
      'branch_created',
      'branch_updated',
      'branch_deactivated',
      'branch_reactivated',
    ]);
  });

  it('pages 50 rows by default and 200 at most (S40)', () => {
    expect(AUDIT_PAGE_DEFAULT_LIMIT).toBe(50);
    expect(AUDIT_PAGE_MAX_LIMIT).toBe(200);
  });

  it('leaves the throttled attempts out unless the request asks for them (S41)', () => {
    expect([...AUDIT_EVENTS_HIDDEN_BY_DEFAULT]).toEqual(['attempt_throttled']);
    // Hidden by default, but a known event: asking for it is not an error.
    expect(IDENTITY_AUDIT_EVENTS).toContain('attempt_throttled');
    expect(AUDIT_EVENTS_HIDDEN_BY_DEFAULT.length).toBeLessThan(IDENTITY_AUDIT_EVENTS.length);
  });
});
