import { describe, expect, it } from 'vitest';
import { isDatabaseContention } from './database-contention';

/**
 * The classifier that keeps a burst from turning into a 500 (S23) without hiding
 * a database that is down (S34): only the failures of a busy server are a
 * contention, everything else keeps its error path.
 */
describe('isDatabaseContention (S23, S34)', () => {
  it('recognises the pool checkout timeout of a burst', () => {
    // `pg-pool` raises exactly this, with no SQLSTATE, when the queue never gets
    // a connection before `connectionTimeoutMillis`.
    expect(isDatabaseContention(new Error('timeout exceeded when trying to connect'))).toBe(true);
  });

  it.each(['40001', '40P01', '55P03'])('recognises the busy SQLSTATE %s', (code) => {
    expect(isDatabaseContention(Object.assign(new Error('conflicto'), { code }))).toBe(true);
    // drizzle wraps a failed statement, so the driver error travels as `cause`.
    expect(isDatabaseContention(new Error('Failed query', { cause: { code } }))).toBe(true);
  });

  it.each([
    // The database is not there: S34 keeps the error envelope.
    ['ECONNREFUSED', 'connect ECONNREFUSED 127.0.0.1:5432'],
    // The server or the connection went away.
    ['08006', 'connection failure'],
    ['57P01', 'terminating connection due to administrator command'],
    ['57P03', 'the database system is starting up'],
    // Nothing to do with the load: a real defect.
    ['23505', 'duplicate key value violates unique constraint'],
    ['42P01', 'relation "identity_session" does not exist'],
  ])('does not classify %s (%s) as contention', (code, message) => {
    expect(isDatabaseContention(Object.assign(new Error(message), { code }))).toBe(false);
  });

  it('does not classify a failure that carries nothing at all', () => {
    expect(isDatabaseContention(undefined)).toBe(false);
    expect(isDatabaseContention(null)).toBe(false);
    expect(isDatabaseContention('timeout exceeded when trying to connect')).toBe(false);
    expect(isDatabaseContention(new Error('la auditoría no responde'))).toBe(false);
  });
});
