import type { AppConfig } from '../../../platform/config/app.config';
import type { LoginThrottlePolicy } from '../domain/login-throttle';
import type { SessionExpiryPolicy } from '../domain/session';
import type { SessionCookieSettings } from './session-cookie';

/**
 * The validated platform configuration, in the three shapes the identity block
 * uses. Keeping the conversion here means the use cases receive durations and
 * limits, never an environment variable name.
 */
export function sessionCookieSettingsFrom(
  config: Pick<
    AppConfig,
    'sessionCookieName' | 'sessionCookieSecure' | 'sessionAbsoluteTtlSeconds'
  >,
): SessionCookieSettings {
  return {
    name: config.sessionCookieName,
    secure: config.sessionCookieSecure,
    maxAgeSeconds: config.sessionAbsoluteTtlSeconds,
  };
}

export function sessionExpiryPolicyFrom(
  config: Pick<AppConfig, 'sessionAbsoluteTtlSeconds' | 'sessionIdleTtlSeconds'>,
): SessionExpiryPolicy {
  return {
    absoluteTtlMs: config.sessionAbsoluteTtlSeconds * 1000,
    idleTtlMs: config.sessionIdleTtlSeconds * 1000,
  };
}

export function loginThrottlePolicyFrom(
  config: Pick<AppConfig, 'loginMaxFailures' | 'loginThrottleWindowSeconds'>,
): LoginThrottlePolicy {
  return {
    maxFailures: config.loginMaxFailures,
    windowMs: config.loginThrottleWindowSeconds * 1000,
  };
}
