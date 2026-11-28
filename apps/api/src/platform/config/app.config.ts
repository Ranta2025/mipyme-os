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

export type NodeEnvironment = 'development' | 'test' | 'production';

/** Log levels from least to most verbose. */
export type LogLevel = 'error' | 'warn' | 'info' | 'debug';

export interface AppConfig {
  readonly nodeEnv: NodeEnvironment;
  readonly port: number;
  readonly databaseUrl: string;
  readonly logLevel: LogLevel;
  readonly databaseProbeTimeoutMs: number;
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

const PORT_RANGE = { min: 1, max: 65535 } as const;
const PROBE_TIMEOUT_RANGE = { min: 100, max: 10000 } as const;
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

  if (issues.length > 0) {
    throw new EnvironmentValidationError(issues);
  }

  return { nodeEnv, port, databaseUrl, logLevel, databaseProbeTimeoutMs };
}
