import { describe, expect, it } from 'vitest';
import { isThrottled, throttleWindowStart } from './login-throttle';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, passwordValidationIssues } from './password';
import { isSessionExpired, type Session } from './session';
import {
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
  normalizeUsername,
  usernameValidationIssues,
} from './username';

const CREATED_AT = new Date('2026-01-01T00:00:00.000Z');

function session(overrides: Partial<Session> = {}): Session {
  return {
    id: 'session-1',
    businessId: 'business-1',
    userId: 'user-1',
    tokenHash: 'a'.repeat(64),
    createdAt: CREATED_AT,
    lastUsedAt: CREATED_AT,
    revokedAt: null,
    ...overrides,
  };
}

describe('usernames (S3: unique ignoring case)', () => {
  it('normalizes by trimming and lowercasing, so "Ana" and "ana" are one username', () => {
    expect(normalizeUsername('  Ana ')).toBe('ana');
    expect(normalizeUsername('ana')).toBe(normalizeUsername('ANA'));
  });

  it('accepts letters, digits, dot, dash and underscore', () => {
    expect(usernameValidationIssues('ana.perez_2-x')).toEqual([]);
  });

  it('requires a username', () => {
    expect(usernameValidationIssues('   ')).toEqual(['El usuario es obligatorio.']);
  });

  it('bounds the length', () => {
    expect(usernameValidationIssues('a'.repeat(USERNAME_MIN_LENGTH - 1))).toHaveLength(1);
    expect(usernameValidationIssues('a'.repeat(USERNAME_MAX_LENGTH + 1))).toHaveLength(1);
    expect(usernameValidationIssues('a'.repeat(USERNAME_MIN_LENGTH))).toEqual([]);
  });

  it('refuses characters a keyboard may not produce on a LAN install', () => {
    expect(usernameValidationIssues('ana perez')).toEqual([
      'El usuario solo admite letras, números, punto, guion y guion bajo.',
    ]);
    expect(usernameValidationIssues('ana@empresa')).toHaveLength(1);
  });
});

describe('password policy (S2, S6)', () => {
  it('requires the minimum length', () => {
    expect(passwordValidationIssues('a'.repeat(PASSWORD_MIN_LENGTH - 1))).toEqual([
      `La contraseña debe tener al menos ${PASSWORD_MIN_LENGTH} caracteres.`,
    ]);
    expect(passwordValidationIssues('a'.repeat(PASSWORD_MIN_LENGTH))).toEqual([]);
  });

  it('refuses a blank password', () => {
    expect(passwordValidationIssues('        ')).toEqual(['La contraseña es obligatoria.']);
  });

  it('caps the length so one request cannot exhaust the hasher', () => {
    expect(passwordValidationIssues('a'.repeat(PASSWORD_MAX_LENGTH + 1))).toEqual([
      `La contraseña no puede superar los ${PASSWORD_MAX_LENGTH} caracteres.`,
    ]);
  });

  it('keeps spaces inside the password', () => {
    expect(passwordValidationIssues('frase larga con espacios')).toEqual([]);
  });
});

describe('session expiry (S4: absolute and idle limits)', () => {
  const policy = { absoluteTtlMs: 60_000, idleTtlMs: 10_000 };

  it('expires at the absolute limit even with constant activity', () => {
    const active = session({ lastUsedAt: new Date(CREATED_AT.getTime() + 59_000) });

    expect(isSessionExpired(active, policy, new Date(CREATED_AT.getTime() + 59_999))).toBe(false);
    expect(isSessionExpired(active, policy, new Date(CREATED_AT.getTime() + 60_000))).toBe(true);
  });

  it('expires after the idle limit without activity', () => {
    const idle = session({ lastUsedAt: CREATED_AT });

    expect(isSessionExpired(idle, policy, new Date(CREATED_AT.getTime() + 9_999))).toBe(false);
    expect(isSessionExpired(idle, policy, new Date(CREATED_AT.getTime() + 10_000))).toBe(true);
  });

  it('keeps a session alive while activity stays inside both limits', () => {
    const active = session({ lastUsedAt: new Date(CREATED_AT.getTime() + 40_000) });

    expect(isSessionExpired(active, policy, new Date(CREATED_AT.getTime() + 49_000))).toBe(false);
  });
});

describe('login throttle (S3)', () => {
  const policy = { maxFailures: 3, windowMs: 60_000 };

  it('throttles on the failure that reaches the limit, not before', () => {
    expect(isThrottled(policy, 0)).toBe(false);
    expect(isThrottled(policy, 2)).toBe(false);
    expect(isThrottled(policy, 3)).toBe(true);
    expect(isThrottled(policy, 4)).toBe(true);
  });

  it('windows the failures with the configured window', () => {
    const now = new Date('2026-01-01T00:01:00.000Z');

    expect(throttleWindowStart(policy, now).toISOString()).toBe('2026-01-01T00:00:00.000Z');
  });
});
