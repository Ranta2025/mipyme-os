import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IDENTITY_AUDIT_EVENTS } from '@mipyme-os/contracts';

/**
 * S24: a throttled attempt is stored in the audit trail with its own event, one
 * row per attempt, so it can be investigated without ever counting toward the
 * limit it did not reach.
 *
 * The closed set of events lives in three places — the domain union the code
 * writes, the value list of the database check, and the SQL of the migration that
 * installs that check — and SQL text is not checked by the compiler. A name added
 * to one of them only would compile and then fail at deployment, or be stored by
 * accident, so the three lists are compared here; that the server accepts the row
 * is proven against PostgreSQL by the migration integration suite.
 */

const DOMAIN_SOURCE = join(__dirname, 'audit.ts');
const SCHEMA_SOURCE = join(__dirname, '../infrastructure/identity.schema.ts');
const MIGRATIONS_FOLDER = join(__dirname, '../../../../drizzle');
const EVENT_CHECK = 'identity_audit_log_event_check';

/** Every `'name'` in a SQL/TS value list, in the order it is written. */
function quotedNames(text: string): string[] {
  return [...text.matchAll(/'([a-z_]+)'/gu)].map((match) => match[1] as string);
}

function domainEvents(): string[] {
  const source = readFileSync(DOMAIN_SOURCE, 'utf8');
  const union = /export type AuditEvent =([\s\S]*?);/u.exec(source)?.[1];
  expect(union, 'no se encontró la unión AuditEvent en audit.ts').toBeDefined();
  return quotedNames(union as string);
}

function schemaEvents(): string[] {
  const source = readFileSync(SCHEMA_SOURCE, 'utf8');
  const check = new RegExp(`${EVENT_CHECK}[\\s\\S]*?in \\(([^)]*)\\)`, 'u').exec(source)?.[1];
  expect(check, `no se encontró ${EVENT_CHECK} en identity.schema.ts`).toBeDefined();
  return quotedNames(check as string);
}

/** The newest migration that installs the event check: what a volume ends up with. */
function latestMigrationEvents(): string[] {
  const files = readdirSync(MIGRATIONS_FOLDER)
    .filter((file) => file.endsWith('.sql'))
    .sort();
  const withCheck = files.filter((file) =>
    readFileSync(join(MIGRATIONS_FOLDER, file), 'utf8').includes(`"${EVENT_CHECK}"`),
  );
  const newest = withCheck.at(-1);
  expect(newest, `ninguna migración instala ${EVENT_CHECK}`).toBeDefined();

  const sql = readFileSync(join(MIGRATIONS_FOLDER, newest as string), 'utf8');
  const added = new RegExp(
    `ADD CONSTRAINT "${EVENT_CHECK}" CHECK \\([\\s\\S]*?in \\(([^)]*)\\)`,
    'u',
  ).exec(sql)?.[1];
  expect(
    added,
    `la migración más nueva (${newest as string}) no fija ${EVENT_CHECK}`,
  ).toBeDefined();
  return quotedNames(added as string);
}

describe('audit events (S7, S16, S24)', () => {
  it('stores a throttled attempt with its own event', () => {
    const events = domainEvents();

    expect(events).toContain('attempt_throttled');
    // Its own event, not one of the failures the throttle counts: reusing
    // `login_failed` would make the throttled attempt extend the limit itself.
    expect(events.filter((event) => event.includes('throttl'))).toEqual(['attempt_throttled']);
    expect(events).toContain('login_failed');
    expect(events).toContain('password_change_failed');
  });

  it('lists the same events in the domain union, the schema check and the SQL', () => {
    const domain = domainEvents();

    expect(schemaEvents()).toEqual(domain);
    expect(latestMigrationEvents()).toEqual(domain);
  });

  it('adds the four branch events of S38 to the closed set', () => {
    const events = domainEvents();

    expect(events.slice(-4)).toEqual([
      'branch_created',
      'branch_updated',
      'branch_deactivated',
      'branch_reactivated',
    ]);
  });

  it('offers the contracts list and the events the domain writes as one list', () => {
    // The panel switches on `IDENTITY_AUDIT_EVENTS` (S40); the API writes the
    // union of `audit.ts`. A name added to one of them only would compile and
    // then show up as an unknown event on the screen.
    expect([...IDENTITY_AUDIT_EVENTS]).toEqual(domainEvents());
  });
});
