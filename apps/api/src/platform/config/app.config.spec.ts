import { describe, expect, it } from 'vitest';
import { EnvironmentValidationError, loadAppConfig } from './app.config';

const VALID_DATABASE_URL = 'postgres://mipyme:secreto@localhost:5432/mipyme';

const validEnv = (): NodeJS.ProcessEnv => ({
  DATABASE_URL: VALID_DATABASE_URL,
  PORT: '3000',
});

/** Business defaults of the identity block, documented in the README table. */
const IDENTITY_DEFAULTS = {
  sessionCookieName: 'mipyme_session',
  sessionAbsoluteTtlSeconds: 43_200,
  sessionIdleTtlSeconds: 1_800,
  sessionCookieSecure: false,
  loginMaxFailures: 5,
  loginThrottleWindowSeconds: 900,
  // Trust nobody: a peer that is not a declared proxy cannot choose its own
  // throttle bucket with a header (S3).
  trustedProxyCidrs: [],
};

describe('loadAppConfig', () => {
  it('applies documented defaults for optional variables', () => {
    const config = loadAppConfig(validEnv());

    expect(config).toEqual({
      nodeEnv: 'development',
      port: 3000,
      databaseUrl: VALID_DATABASE_URL,
      logLevel: 'info',
      databaseProbeTimeoutMs: 1000,
      ...IDENTITY_DEFAULTS,
      // S51: the read-only mount of the `backup-status` volume in `api`.
      backupStatusPath: '/backup-status/status.json',
    });
  });

  it('parses every explicit variable', () => {
    const config = loadAppConfig({
      NODE_ENV: 'production',
      PORT: '8080',
      DATABASE_URL: 'postgresql://app:clave@db:5432/mipyme',
      LOG_LEVEL: 'debug',
      DATABASE_PROBE_TIMEOUT_MS: '250',
      IDENTITY_SESSION_COOKIE_NAME: 'sesion',
      IDENTITY_SESSION_ABSOLUTE_TTL_SECONDS: '7200',
      IDENTITY_SESSION_IDLE_TTL_SECONDS: '600',
      IDENTITY_SESSION_COOKIE_SECURE: 'false',
      IDENTITY_LOGIN_MAX_FAILURES: '3',
      IDENTITY_LOGIN_THROTTLE_WINDOW_SECONDS: '120',
      IDENTITY_TRUSTED_PROXY_CIDRS: '10.0.0.0/8, 172.16.0.0/12 ,192.168.0.0/16',
      BACKUP_STATUS_PATH: '/datos/backup-status/status.json',
    });

    expect(config).toEqual({
      nodeEnv: 'production',
      port: 8080,
      databaseUrl: 'postgresql://app:clave@db:5432/mipyme',
      logLevel: 'debug',
      databaseProbeTimeoutMs: 250,
      sessionCookieName: 'sesion',
      sessionAbsoluteTtlSeconds: 7200,
      sessionIdleTtlSeconds: 600,
      sessionCookieSecure: false,
      loginMaxFailures: 3,
      loginThrottleWindowSeconds: 120,
      trustedProxyCidrs: [
        { network: '10.0.0.0', prefix: 8, family: 4 },
        { network: '172.16.0.0', prefix: 12, family: 4 },
        { network: '192.168.0.0', prefix: 16, family: 4 },
      ],
      backupStatusPath: '/datos/backup-status/status.json',
    });
  });

  it('treats a blank backup status path as absent and keeps the documented default (S51)', () => {
    // `compose.yaml` passes an empty variable with `${VAR-default}` when nobody
    // set one; the API must still read the mounted path, not the file system root.
    expect(loadAppConfig({ ...validEnv(), BACKUP_STATUS_PATH: '  ' }).backupStatusPath).toBe(
      '/backup-status/status.json',
    );
  });

  it('trusts no proxy by default and refuses a value that is not a CIDR list (S3)', () => {
    expect(loadAppConfig(validEnv()).trustedProxyCidrs).toEqual([]);
    expect(
      loadAppConfig({ ...validEnv(), IDENTITY_TRUSTED_PROXY_CIDRS: '  ' }).trustedProxyCidrs,
    ).toEqual([]);
    // A variable set to the empty string — what `compose.yaml` passes when
    // `.env` leaves it empty with the `${VAR-default}` form — trusts nobody,
    // instead of silently trusting every peer (S3, blocker V4).
    expect(
      loadAppConfig({ ...validEnv(), IDENTITY_TRUSTED_PROXY_CIDRS: '' }).trustedProxyCidrs,
    ).toEqual([]);
    for (const value of ['10.0.0.0', '10.0.0.0/33', 'proxies/8', '10.0.0.0/8,nada']) {
      expect(() => loadAppConfig({ ...validEnv(), IDENTITY_TRUSTED_PROXY_CIDRS: value })).toThrow(
        EnvironmentValidationError,
      );
    }
  });

  it('turns the session cookie Secure on in production by default (S4)', () => {
    expect(loadAppConfig({ ...validEnv(), NODE_ENV: 'production' }).sessionCookieSecure).toBe(true);
    expect(loadAppConfig({ ...validEnv(), NODE_ENV: 'test' }).sessionCookieSecure).toBe(false);
  });

  it('lets the local HTTP install turn Secure off explicitly', () => {
    const config = loadAppConfig({
      ...validEnv(),
      NODE_ENV: 'production',
      IDENTITY_SESSION_COOKIE_SECURE: 'false',
    });

    expect(config.sessionCookieSecure).toBe(false);
  });

  it('rejects an unknown Secure value instead of guessing', () => {
    expect(() => loadAppConfig({ ...validEnv(), IDENTITY_SESSION_COOKIE_SECURE: 'si' })).toThrow(
      EnvironmentValidationError,
    );
  });

  it('rejects a cookie name that is not a valid cookie token', () => {
    expect(() =>
      loadAppConfig({ ...validEnv(), IDENTITY_SESSION_COOKIE_NAME: 'mi sesion' }),
    ).toThrow(EnvironmentValidationError);
  });

  it('rejects session lifetimes outside the documented range', () => {
    expect(() =>
      loadAppConfig({ ...validEnv(), IDENTITY_SESSION_ABSOLUTE_TTL_SECONDS: '30' }),
    ).toThrow(EnvironmentValidationError);
    expect(() => loadAppConfig({ ...validEnv(), IDENTITY_SESSION_IDLE_TTL_SECONDS: '0' })).toThrow(
      EnvironmentValidationError,
    );
  });

  it('rejects an idle limit longer than the absolute one, which would never apply', () => {
    expect(() =>
      loadAppConfig({
        ...validEnv(),
        IDENTITY_SESSION_ABSOLUTE_TTL_SECONDS: '600',
        IDENTITY_SESSION_IDLE_TTL_SECONDS: '1200',
      }),
    ).toThrow(EnvironmentValidationError);
  });

  it('rejects throttle limits outside the documented range', () => {
    expect(() => loadAppConfig({ ...validEnv(), IDENTITY_LOGIN_MAX_FAILURES: '0' })).toThrow(
      EnvironmentValidationError,
    );
    expect(() =>
      loadAppConfig({ ...validEnv(), IDENTITY_LOGIN_THROTTLE_WINDOW_SECONDS: '0' }),
    ).toThrow(EnvironmentValidationError);
  });

  it('rejects a missing DATABASE_URL', () => {
    const run = () => loadAppConfig({ PORT: '3000' });

    expect(run).toThrow(EnvironmentValidationError);
    expect(run).toThrow(/DATABASE_URL/);
  });

  it('rejects an empty DATABASE_URL as missing', () => {
    expect(() => loadAppConfig({ DATABASE_URL: '   ' })).toThrow(EnvironmentValidationError);
  });

  it('rejects a DATABASE_URL that is not PostgreSQL', () => {
    expect(() =>
      loadAppConfig({ DATABASE_URL: 'mysql://mipyme:secreto@localhost:3306/mipyme' }),
    ).toThrow(EnvironmentValidationError);
  });

  it('never echoes the credentials of an invalid DATABASE_URL', () => {
    const run = () => loadAppConfig({ DATABASE_URL: 'mysql://mipyme:secreto@localhost/mipyme' });

    let message = '';
    try {
      run();
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toContain('DATABASE_URL');
    expect(message).not.toContain('secreto');
    expect(message).not.toContain('mysql://');
  });

  it.each([['abc'], ['0'], ['-1'], ['70000'], ['3000.5']])('rejects PORT=%s', (port) => {
    expect(() => loadAppConfig({ ...validEnv(), PORT: port })).toThrow(EnvironmentValidationError);
  });

  it('rejects an unknown NODE_ENV', () => {
    expect(() => loadAppConfig({ ...validEnv(), NODE_ENV: 'staging' })).toThrow(
      EnvironmentValidationError,
    );
  });

  it('rejects an unknown LOG_LEVEL', () => {
    expect(() => loadAppConfig({ ...validEnv(), LOG_LEVEL: 'verbose' })).toThrow(
      EnvironmentValidationError,
    );
  });

  it('rejects a probe timeout below the documented minimum', () => {
    expect(() => loadAppConfig({ ...validEnv(), DATABASE_PROBE_TIMEOUT_MS: '50' })).toThrow(
      EnvironmentValidationError,
    );
  });

  it('reports every invalid variable at once instead of stopping at the first', () => {
    let issues: readonly { variable: string }[] = [];
    try {
      loadAppConfig({ PORT: 'abc', DATABASE_URL: 'sin-esquema', LOG_LEVEL: 'chill' });
    } catch (error) {
      if (error instanceof EnvironmentValidationError) {
        issues = error.issues;
      }
    }

    expect(issues.map((issue) => issue.variable)).toEqual(['PORT', 'DATABASE_URL', 'LOG_LEVEL']);
  });
});
