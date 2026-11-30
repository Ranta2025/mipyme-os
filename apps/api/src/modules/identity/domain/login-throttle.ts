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
    loginThrottleBucketName({ kind: 'username', username: key.username }),
    loginThrottleBucketName({ kind: 'address', address: key.address }),
  ].sort();
}

/**
 * What one count of the failure window says (S3, S23).
 *
 * `failures` is the number the limit is applied to, and it is the **union**: the
 * failures of this username or this address, which is how `countFailures` asks
 * the audit trail. The per-bucket counts and instants are what tells the process
 * which of the two buckets really reached the limit, because a union at the limit
 * can be the sum of two buckets that are each still below it.
 */
export interface LoginFailureCounts {
  /** Failures of this username or this address inside the window. */
  readonly failures: number;
  /** Moment of the oldest failure of that union, `null` when it is empty. */
  readonly oldestFailureAt: Date | null;
  /** Failures of this username inside the window. */
  readonly usernameFailures: number;
  readonly oldestUsernameFailureAt: Date | null;
  /** Failures from this address inside the window. */
  readonly addressFailures: number;
  readonly oldestAddressFailureAt: Date | null;
}

/**
 * A window the process remembers as exhausted, and which attempts it closes
 * (S3, S23).
 *
 * `pair` is the exact pair of one attempt: it closes that username from that
 * address and nothing else, which is the widest window a union that no single
 * bucket filled can justify.
 */
export type LoginThrottleBucket =
  | { readonly kind: 'username'; readonly username: string }
  | { readonly kind: 'address'; readonly address: string }
  | { readonly kind: 'pair'; readonly username: string; readonly address: string };

/**
 * The name of one bucket: the string the database lock of that bucket is made
 * from, so the locks of PostgreSQL and the memory of this process cannot name the
 * same bucket differently.
 */
export function loginThrottleBucketName(
  bucket: Exclude<LoginThrottleBucket, { kind: 'pair' }>,
): string {
  return bucket.kind === 'username'
    ? `identity_login:username:${bucket.username}`
    : `identity_login:address:${bucket.address}`;
}

/** The name of the exact pair of an attempt, which no database lock uses. */
export function loginThrottlePairName(key: {
  readonly username: string;
  readonly address: string;
}): string {
  // JSON keeps the two values apart whatever characters a username may hold.
  return `identity_login:pair:${JSON.stringify([key.username, key.address])}`;
}

export interface LoginWindowMark {
  readonly bucket: LoginThrottleBucket;
  /** Instant at which the mark stops refusing attempts. */
  readonly until: Date;
}

/**
 * The window once one more failure of this username and this address is counted.
 *
 * The new failure is the newest one, so no oldest instant moves; a bucket that
 * was empty starts its window now.
 */
export function windowAfterFailure(counted: LoginFailureCounts, at: Date): LoginFailureCounts {
  return {
    failures: counted.failures + 1,
    oldestFailureAt: counted.oldestFailureAt ?? at,
    usernameFailures: counted.usernameFailures + 1,
    oldestUsernameFailureAt: counted.oldestUsernameFailureAt ?? at,
    addressFailures: counted.addressFailures + 1,
    oldestAddressFailureAt: counted.oldestAddressFailureAt ?? at,
  };
}

/**
 * Which windows a count that reached the limit really exhausts (S3, S23).
 *
 * `countFailures` counts the union of the two buckets, so reaching the limit does
 * not say which bucket filled it. Remembering both would refuse attempts the
 * count still allows: the username of a stranger whose only failure is the one an
 * already exhausted address gave it would be locked out for the rest of the
 * window. So only the buckets that reached the limit **on their own** are
 * remembered, and when neither did — the union is the sum of two buckets below
 * the limit — the mark is the exact pair of this attempt, the widest window that
 * union really closes.
 *
 * The instant is exact while the mark is in force: nothing of the marked window
 * is admitted, so no failure of it can be added, and the count falls below the
 * limit exactly when the oldest counted failure of that window leaves it. A mark
 * that expires too early only costs a new count; one that lasts too long would
 * refuse an attempt the database allows, which is the bug this rule fixes.
 */
export function exhaustedWindowMarks(
  policy: LoginThrottlePolicy,
  key: { readonly username: string; readonly address: string },
  window: LoginFailureCounts,
  now: Date,
): readonly LoginWindowMark[] {
  if (!isThrottled(policy, window.failures)) {
    return [];
  }
  // A bucket that reached the limit holds a counted failure, so its oldest
  // instant is never `null`; `now` is only the fallback of an impossible state.
  const untilOf = (oldest: Date | null): Date =>
    new Date((oldest ?? now).getTime() + policy.windowMs);

  const marks: LoginWindowMark[] = [];
  if (isThrottled(policy, window.usernameFailures)) {
    marks.push({
      bucket: { kind: 'username', username: key.username },
      until: untilOf(window.oldestUsernameFailureAt),
    });
  }
  if (isThrottled(policy, window.addressFailures)) {
    marks.push({
      bucket: { kind: 'address', address: key.address },
      until: untilOf(window.oldestAddressFailureAt),
    });
  }
  if (marks.length > 0) {
    return marks;
  }
  return [
    {
      bucket: { kind: 'pair', username: key.username, address: key.address },
      until: untilOf(window.oldestFailureAt),
    },
  ];
}
