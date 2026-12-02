/**
 * Typed, validated environment configuration.
 *
 * Validation is strict and eager: every declared variable is checked, every
 * problem is collected and reported at once, and the process refuses to start
 * with an invalid environment. This module deliberately has no dependencies
 * (no `dotenv`, no `@nestjs/config`, no `zod`): the schema is small enough that
 * a hand-written validator is cheaper than a dependency on a 6 GB machine, and
 * it is plain TypeScript, so it is unit-tested without a Nest container.
 */

import { type CidrRange, parseCidr } from '../net/cidr';
import { BACKUP_STATUS_DEFAULT_FILE_PATH, BACKUP_STATUS_FILE_ENV } from '@mipyme-os/contracts';

export type NodeEnvironment = 'development' | 'test' | 'production';

/** Log levels from least to most verbose. */
export type LogLevel = 'error' | 'warn' | 'info' | 'debug';

export interface AppConfig {
  readonly nodeEnv: NodeEnvironment;
  readonly port: number;
  readonly databaseUrl: string;
  readonly logLevel: LogLevel;
  readonly databaseProbeTimeoutMs: number;
  /** Name of the HttpOnly session cookie the panel receives (S4). */
  readonly sessionCookieName: string;
  /** Longest life of a session, activity or not (S4). */
  readonly sessionAbsoluteTtlSeconds: number;
  /** How long a session survives without a request (S4). */
  readonly sessionIdleTtlSeconds: number;
  /** `Secure` flag of the session cookie: on for HTTPS, off for a local HTTP install (S4). */
  readonly sessionCookieSecure: boolean;
  /** Failed logins tolerated per username and per address before the 429 (S3). */
  readonly loginMaxFailures: number;
  /** Window of the login throttle, in seconds (S3). */
  readonly loginThrottleWindowSeconds: number;
  /**
   * Peers whose `X-Real-IP` is believed, already parsed (S3). Empty — the
   * default — trusts nobody, so every request is counted by its socket address
   * and a client cannot pick its own throttle bucket with a header.
   */
  readonly trustedProxyCidrs: readonly CidrRange[];
  /**
   * Path of the backup status file the API reads (S51): `BACKUP_STATUS_PATH`, the
   * read-only mount of the `backup-status` volume. Optional so a harness that
   * boots the API without backups falls back to the documented default instead of
   * inventing a path; `loadAppConfig` always resolves it.
   */
  readonly backupStatusPath?: string;
}

/** Nest provider token for the validated configuration. */
export const APP_CONFIG = Symbol('APP_CONFIG');

export interface ConfigIssue {
  readonly variable: string;
  readonly message: string;
}

/** Thrown by `loadAppConfig`; the boot sequence fails fast on it. */
export class EnvironmentValidationError extends Error {
  readonly issues: readonly ConfigIssue[];

  constructor(issues: readonly ConfigIssue[]) {
    super(
      `Configuración de entorno inválida: ${issues
        .map((issue) => `${issue.variable} ${issue.message}`)
        .join(' | ')}`,
    );
    this.name = 'EnvironmentValidationError';
    this.issues = issues;
  }
}

const DEFAULT_NODE_ENV: NodeEnvironment = 'development';
const DEFAULT_PORT = 3000;
const DEFAULT_LOG_LEVEL: LogLevel = 'info';
const DEFAULT_DATABASE_PROBE_TIMEOUT_MS = 1000;
const DEFAULT_SESSION_COOKIE_NAME = 'mipyme_session';
/** 12 hours: a full shift without signing in again. */
const DEFAULT_SESSION_ABSOLUTE_TTL_SECONDS = 43_200;
/** 30 minutes without a request. */
const DEFAULT_SESSION_IDLE_TTL_SECONDS = 1_800;
const DEFAULT_LOGIN_MAX_FAILURES = 5;
const DEFAULT_LOGIN_THROTTLE_WINDOW_SECONDS = 900;

const PORT_RANGE = { min: 1, max: 65535 } as const;
const PROBE_TIMEOUT_RANGE = { min: 100, max: 10000 } as const;
const SESSION_TTL_RANGE = { min: 60, max: 31_536_000 } as const;
const LOGIN_MAX_FAILURES_RANGE = { min: 1, max: 100 } as const;
const LOGIN_THROTTLE_WINDOW_RANGE = { min: 1, max: 86_400 } as const;
/** A cookie name is a token, not free text: it ends up in a `Set-Cookie` header. */
const COOKIE_NAME_PATTERN = /^[A-Za-z0-9._-]+$/;
const COOKIE_SECURE_MODES = ['auto', 'true', 'false'] as const;
const NODE_ENVIRONMENTS: readonly NodeEnvironment[] = ['development', 'test', 'production'];
const LOG_LEVELS: readonly LogLevel[] = ['error', 'warn', 'info', 'debug'];
const POSTGRES_PROTOCOLS = ['postgres:', 'postgresql:'];

/** Reads a variable, treating an empty or blank value as absent. */
function read(env: NodeJS.ProcessEnv, variable: string): string | undefined {
  const raw = env[variable];
  const trimmed = raw?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}

function readInteger(
  issues: ConfigIssue[],
  env: NodeJS.ProcessEnv,
  variable: string,
  range: { readonly min: number; readonly max: number },
  fallback: number,
): number {
  const raw = read(env, variable);
  if (raw === undefined) {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < range.min || parsed > range.max) {
    issues.push({
      variable,
      message: `debe ser un número entero entre ${range.min} y ${range.max}.`,
    });
    return fallback;
  }
  return parsed;
}

function readOneOf<T extends string>(
  issues: ConfigIssue[],
  env: NodeJS.ProcessEnv,
  variable: string,
  allowed: readonly T[],
  fallback: T,
): T {
  const raw = read(env, variable);
  if (raw === undefined) {
    return fallback;
  }
  const match = allowed.find((candidate) => candidate === raw);
  if (match === undefined) {
    issues.push({ variable, message: `debe ser uno de: ${allowed.join(', ')}.` });
    return fallback;
  }
  return match;
}

/**
 * The DATABASE_URL value is never echoed: it usually carries the password, and
 * a boot error ends up in CI logs and issue reports.
 */
function readDatabaseUrl(issues: ConfigIssue[], env: NodeJS.ProcessEnv): string {
  const raw = read(env, 'DATABASE_URL');
  if (raw === undefined) {
    issues.push({ variable: 'DATABASE_URL', message: 'es obligatoria.' });
    return '';
  }
  let url: URL | undefined;
  try {
    url = new URL(raw);
  } catch {
    url = undefined;
  }
  if (url === undefined || !POSTGRES_PROTOCOLS.includes(url.protocol)) {
    issues.push({
      variable: 'DATABASE_URL',
      message: 'debe ser una URL de PostgreSQL (postgres:// o postgresql://).',
    });
    return '';
  }
  return raw;
}

function readCookieName(issues: ConfigIssue[], env: NodeJS.ProcessEnv): string {
  const raw = read(env, 'IDENTITY_SESSION_COOKIE_NAME');
  if (raw === undefined) {
    return DEFAULT_SESSION_COOKIE_NAME;
  }
  if (!COOKIE_NAME_PATTERN.test(raw)) {
    issues.push({
      variable: 'IDENTITY_SESSION_COOKIE_NAME',
      message: 'solo admite letras, números, punto, guion y guion bajo.',
    });
    return DEFAULT_SESSION_COOKIE_NAME;
  }
  return raw;
}

/**
 * `auto` (the default) turns the flag on in production and off everywhere else,
 * so the online demo ships secure while a local install over HTTP keeps working.
 */
function readCookieSecure(
  issues: ConfigIssue[],
  env: NodeJS.ProcessEnv,
  nodeEnv: NodeEnvironment,
): boolean {
  const mode = readOneOf(
    issues,
    env,
    'IDENTITY_SESSION_COOKIE_SECURE',
    COOKIE_SECURE_MODES,
    'auto',
  );
  return mode === 'auto' ? nodeEnv === 'production' : mode === 'true';
}

/**
 * `IDENTITY_TRUSTED_PROXY_CIDRS` is a comma-separated list of CIDRs: those
 * peers may report the client address in `X-Real-IP`. Every value is parsed at
 * boot, so a typo stops the process instead of silently trusting nothing (or
 * everything) and leaving the per-address throttle keyed on the proxy.
 */
function readTrustedProxies(issues: ConfigIssue[], env: NodeJS.ProcessEnv): readonly CidrRange[] {
  const raw = read(env, 'IDENTITY_TRUSTED_PROXY_CIDRS');
  if (raw === undefined) {
    return [];
  }
  const values = raw
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value !== '');
  const ranges: CidrRange[] = [];
  for (const value of values) {
    const range = parseCidr(value);
    if (range === undefined) {
      issues.push({
        variable: 'IDENTITY_TRUSTED_PROXY_CIDRS',
        message: 'admite solo rangos CIDR separados por comas, por ejemplo 10.0.0.0/8.',
      });
      return [];
    }
    ranges.push(range);
  }
  return ranges;
}

/**
 * Validates the whole environment and returns the typed configuration.
 * Variables outside this schema (the ones the operating system owns) are left
 * untouched on purpose: a shared process environment is not a closed schema.
 *
 * @throws EnvironmentValidationError with one issue per invalid variable.
 */
export function loadAppConfig(env: NodeJS.ProcessEnv): AppConfig {
  const issues: ConfigIssue[] = [];

  const nodeEnv = readOneOf(issues, env, 'NODE_ENV', NODE_ENVIRONMENTS, DEFAULT_NODE_ENV);
  const port = readInteger(issues, env, 'PORT', PORT_RANGE, DEFAULT_PORT);
  const databaseUrl = readDatabaseUrl(issues, env);
  const logLevel = readOneOf(issues, env, 'LOG_LEVEL', LOG_LEVELS, DEFAULT_LOG_LEVEL);
  const databaseProbeTimeoutMs = readInteger(
    issues,
    env,
    'DATABASE_PROBE_TIMEOUT_MS',
    PROBE_TIMEOUT_RANGE,
    DEFAULT_DATABASE_PROBE_TIMEOUT_MS,
  );
  const sessionCookieName = readCookieName(issues, env);
  const sessionAbsoluteTtlSeconds = readInteger(
    issues,
    env,
    'IDENTITY_SESSION_ABSOLUTE_TTL_SECONDS',
    SESSION_TTL_RANGE,
    DEFAULT_SESSION_ABSOLUTE_TTL_SECONDS,
  );
  const sessionIdleTtlSeconds = readInteger(
    issues,
    env,
    'IDENTITY_SESSION_IDLE_TTL_SECONDS',
    SESSION_TTL_RANGE,
    DEFAULT_SESSION_IDLE_TTL_SECONDS,
  );
  if (sessionIdleTtlSeconds > sessionAbsoluteTtlSeconds) {
    // The idle limit would never apply: the absolute one always expires first.
    issues.push({
      variable: 'IDENTITY_SESSION_IDLE_TTL_SECONDS',
      message: 'no puede superar a IDENTITY_SESSION_ABSOLUTE_TTL_SECONDS.',
    });
  }
  const sessionCookieSecure = readCookieSecure(issues, env, nodeEnv);
  const loginMaxFailures = readInteger(
    issues,
    env,
    'IDENTITY_LOGIN_MAX_FAILURES',
    LOGIN_MAX_FAILURES_RANGE,
    DEFAULT_LOGIN_MAX_FAILURES,
  );
  const loginThrottleWindowSeconds = readInteger(
    issues,
    env,
    'IDENTITY_LOGIN_THROTTLE_WINDOW_SECONDS',
    LOGIN_THROTTLE_WINDOW_RANGE,
    DEFAULT_LOGIN_THROTTLE_WINDOW_SECONDS,
  );
  const trustedProxyCidrs = readTrustedProxies(issues, env);
  // The status file of S51: the read-only mount of the `backup-status` volume,
  // so the API never sees the dumps. A blank value (what `${VAR-default}` passes
  // when nobody set one) is the default, not the file system root.
  const backupStatusPath = read(env, BACKUP_STATUS_FILE_ENV) ?? BACKUP_STATUS_DEFAULT_FILE_PATH;

  if (issues.length > 0) {
    throw new EnvironmentValidationError(issues);
  }

  return {
    nodeEnv,
    port,
    databaseUrl,
    logLevel,
    databaseProbeTimeoutMs,
    sessionCookieName,
    sessionAbsoluteTtlSeconds,
    sessionIdleTtlSeconds,
    sessionCookieSecure,
    loginMaxFailures,
    loginThrottleWindowSeconds,
    trustedProxyCidrs,
    backupStatusPath,
  };
}
