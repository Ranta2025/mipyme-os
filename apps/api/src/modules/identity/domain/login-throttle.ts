/**
 * Login throttle rule (S3): repeated failures are counted per username and per
 * address, and once the limit is reached every attempt answers the same 429
 * until the oldest failure falls out of the window.
 *
 * The rule is a pure function so the boundary — the failure that reaches the
 * limit is already throttled — is not left to an off-by-one in a query.
 */
export interface LoginThrottlePolicy {
  readonly maxFailures: number;
  readonly windowMs: number;
}

export function isThrottled(policy: LoginThrottlePolicy, failures: number): boolean {
  return failures >= policy.maxFailures;
}

/** First instant of the window: failures at or after it are still counted. */
export function throttleWindowStart(policy: LoginThrottlePolicy, now: Date): Date {
  return new Date(now.getTime() - policy.windowMs);
}

/**
 * The two admission buckets an attempt spends: its normalized username and its
 * address (S3, S22).
 *
 * They are returned sorted and with a fixed prefix because every path takes them
 * in that order and the database locks are keyed by that string: an unsorted pair
 * is the deadlock between two attempts that share only one of the two buckets
 * (decision 0007). The same names key the in-flight slots of this process (S23).
 */
export function loginThrottleLockNames(key: {
  readonly username: string;
  readonly address: string;
}): readonly string[] {
  return [
    `identity_login:username:${key.username}`,
    `identity_login:address:${key.address}`,
  ].sort();
}
