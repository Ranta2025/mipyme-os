import { IDENTITY_AUDIT_EVENTS, type AuditLogEntry } from '@mipyme-os/contracts';
import { describe, expect, it } from 'vitest';
import {
  EMPTY_AUDIT_FILTERS,
  auditEntryAbout,
  auditEntryActor,
  auditEntryRoleChange,
  auditEventLabel,
  auditFiltersActive,
  auditListQuery,
  formatAuditInstant,
} from './audit';

const OWNER = { name: 'Ana Pérez', username: 'ana' } as const;

function entry(overrides: Partial<AuditLogEntry>): AuditLogEntry {
  return {
    event: 'setup',
    occurredAt: '2026-12-02T03:30:00.000Z',
    actor: OWNER,
    targetUser: null,
    oldRole: null,
    newRole: null,
    branch: null,
    attemptedUsername: null,
    address: null,
    ...overrides,
  };
}

describe('audit trail of S40 on the web', () => {
  it('labels every event of the contract in Spanish', () => {
    const labels = IDENTITY_AUDIT_EVENTS.map((event) => auditEventLabel(event));

    expect(labels).toHaveLength(IDENTITY_AUDIT_EVENTS.length);
    for (const label of labels) {
      expect(label.trim()).not.toBe('');
    }
    // No two events share a label: the screen would show the same word twice.
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('shows the instant in the given zone, never the raw ISO string', () => {
    const iso = '2026-12-02T03:30:00.000Z';

    expect(formatAuditInstant(iso, 'UTC')).toContain('3:30');
    // The browser zone is what the screen uses; the zone parameter proves the
    // conversion happens instead of printing the instant as it arrived.
    expect(formatAuditInstant(iso, 'Asia/Tokyo')).toContain('12:30');
    expect(formatAuditInstant(iso, 'UTC')).not.toContain(iso);
  });

  it('names who did it, and says so when nobody was signed in', () => {
    expect(auditEntryActor(entry({}))).toBe('Ana Pérez (ana)');
    expect(
      auditEntryActor(entry({ event: 'login_failed', actor: null, attemptedUsername: 'maria' })),
    ).toBe('Sin sesión');
  });

  it('names the user or the branch the row is about', () => {
    expect(
      auditEntryAbout(
        entry({ event: 'user_deactivated', targetUser: { name: 'Beto Ruiz', username: 'beto' } }),
      ),
    ).toBe('Beto Ruiz (beto)');
    expect(
      auditEntryAbout(entry({ event: 'branch_updated', branch: { id: 'b-1', name: 'Centro' } })),
    ).toBe('Sucursal Centro');
    expect(
      auditEntryAbout(entry({ event: 'login_failed', actor: null, attemptedUsername: 'maria' })),
    ).toBe('Usuario maria');
    expect(auditEntryAbout(entry({ event: 'setup' }))).toBe('—');
  });

  it('describes a role change with the role names the shell uses', () => {
    expect(
      auditEntryRoleChange(
        entry({ event: 'user_role_changed', oldRole: 'cashier', newRole: 'admin' }),
      ),
    ).toBe('Cajero → Administrador');
    expect(auditEntryRoleChange(entry({ event: 'branch_created' }))).toBeNull();
  });
});

describe('audit filters of S40', () => {
  it('sends no query at all when nothing is filtered', () => {
    expect(auditListQuery(EMPTY_AUDIT_FILTERS)).toEqual({});
    expect(auditFiltersActive(EMPTY_AUDIT_FILTERS)).toBe(false);
  });

  it('turns the picked days into inclusive instants of the browser day', () => {
    const query = auditListQuery({
      ...EMPTY_AUDIT_FILTERS,
      from: '2026-12-01',
      to: '2026-12-05',
    });

    expect(query.from).toBe(new Date(2026, 11, 1, 0, 0, 0, 0).toISOString());
    expect(query.to).toBe(new Date(2026, 11, 5, 23, 59, 59, 999).toISOString());
  });

  it('sends the chosen event types and the chosen user, and nothing else', () => {
    const filters = {
      ...EMPTY_AUDIT_FILTERS,
      events: ['login_failed', 'logout'] as const,
      userId: 'user-2',
    };

    expect(auditListQuery(filters)).toEqual({
      events: ['login_failed', 'logout'],
      userId: 'user-2',
    });
    expect(auditFiltersActive(filters)).toBe(true);
  });

  it('leaves the hidden event out unless it is asked for', () => {
    // No events picked means the API default, which hides `attempt_throttled` (S41).
    expect(auditListQuery({ ...EMPTY_AUDIT_FILTERS, userId: 'user-2' }).events).toBeUndefined();
    expect(
      auditListQuery({ ...EMPTY_AUDIT_FILTERS, events: ['attempt_throttled'] }).events,
    ).toEqual(['attempt_throttled']);
  });
});
