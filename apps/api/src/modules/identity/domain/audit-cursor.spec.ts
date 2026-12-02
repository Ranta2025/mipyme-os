import { describe, expect, it } from 'vitest';
import { decodeAuditCursor, encodeAuditCursor } from './audit-cursor';

/**
 * The opaque cursor of the audit page (S40): the screen sends it back unchanged,
 * so an unreadable value must be refused instead of silently read as the end of
 * the trail.
 */
function payload(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

describe('audit cursor (S40)', () => {
  it('round-trips the instant and the id of the last row of a page', () => {
    const cursor = {
      occurredAt: new Date('2026-01-02T03:04:05.678Z'),
      id: '6f2f0f74-4c1c-4a63-9c1d-2a4b8f0d7e11',
    };

    expect(decodeAuditCursor(encodeAuditCursor(cursor))).toEqual(cursor);
  });

  it('is opaque enough that the screen cannot read it as the row pair', () => {
    const encoded = encodeAuditCursor({
      occurredAt: new Date('2026-01-02T03:04:05.678Z'),
      id: '6f2f0f74-4c1c-4a63-9c1d-2a4b8f0d7e11',
    });

    expect(encoded).not.toContain('2026-01-02');
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/u);
  });

  it('normalizes the id spelling, so any case names the same row', () => {
    const decoded = decodeAuditCursor(
      payload({ t: '2026-01-02T03:04:05.678Z', i: '6F2F0F74-4C1C-4A63-9C1D-2A4B8F0D7E11' }),
    );

    expect(decoded?.id).toBe('6f2f0f74-4c1c-4a63-9c1d-2a4b8f0d7e11');
  });

  it.each([
    [''],
    ['not a cursor'],
    [payload({})],
    [payload({ t: 'no es una fecha', i: '6f2f0f74-4c1c-4a63-9c1d-2a4b8f0d7e11' })],
    [payload({ t: '2026-01-02T03:04:05.678Z', i: 'abc' })],
    [payload({ t: '2026-01-02T03:04:05.678Z' })],
    [Buffer.from('[]', 'utf8').toString('base64url')],
  ])('answers undefined for %s so the endpoint can answer 400', (value) => {
    expect(decodeAuditCursor(value)).toBeUndefined();
  });
});
