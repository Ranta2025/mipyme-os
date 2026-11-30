import type {
  LoginAdmission,
  LoginAdmissionRepository,
} from '../application/ports/login-admission.repository';
import type { LoginAttemptKey } from '../application/ports/login-throttle.repository';
import {
  loginThrottleBucketName,
  loginThrottleLockNames,
  loginThrottlePairName,
  type LoginThrottleBucket,
} from '../domain/login-throttle';

/**
 * What this API process remembers about the attempts of a bucket (S23).
 *
 * A `Map` keyed by the same names the database locks use, so the username bucket
 * and the address bucket are the same pair on both sides. The operations are
 * synchronous, so a check-then-increment is atomic in the event loop: no `await`
 * between reading the counter and writing it, which is what makes a parallel
 * burst reserve slots without racing.
 *
 * It holds two things, both transient: the slots of the attempts that are
 * verifying a password right now, and until when a window the database reported
 * as exhausted stays exhausted. The second one is what makes a burst cheap: the
 * attempt that reaches the limit writes down the instant the window clears, and
 * the thousands of attempts behind it are refused without a count and without a
 * lock. The failures themselves are never here — they are audit rows — so the
 * entity that survives a restart loses nothing but these caches, which the next
 * unit re-reads.
 *
 * A mark covers one bucket or the exact pair of an attempt, never both buckets
 * at once (S3): the count of the database is a union, so an attempt can reach the
 * limit while its username holds a single failure, and marking the username then
 * would refuse an attempt the count still allows.
 */
export class InMemoryLoginAdmission implements LoginAdmissionRepository {
  private readonly inFlightByBucket = new Map<string, number>();
  /** Exhausted windows of one bucket, keyed by the name the database lock uses. */
  private readonly exhaustedUntilByBucket = new Map<string, number>();
  /** Exhausted windows of one exact pair of username and address. */
  private readonly exhaustedUntilByPair = new Map<string, number>();

  inFlight(key: LoginAttemptKey): number {
    return Math.max(
      0,
      ...loginThrottleLockNames(key).map((name) => this.inFlightByBucket.get(name) ?? 0),
    );
  }

  reserve(key: LoginAttemptKey, slots: number): LoginAdmission | undefined {
    if (slots <= 0) {
      return undefined;
    }
    const buckets = loginThrottleLockNames(key);
    if (buckets.some((name) => (this.inFlightByBucket.get(name) ?? 0) >= slots)) {
      return undefined;
    }
    for (const name of buckets) {
      this.inFlightByBucket.set(name, (this.inFlightByBucket.get(name) ?? 0) + 1);
    }

    let released = false;
    return {
      release: (): void => {
        if (released) {
          return;
        }
        released = true;
        for (const name of buckets) {
          const remaining = (this.inFlightByBucket.get(name) ?? 1) - 1;
          if (remaining <= 0) {
            this.inFlightByBucket.delete(name);
          } else {
            this.inFlightByBucket.set(name, remaining);
          }
        }
      },
    };
  }

  markWindowExhausted(bucket: LoginThrottleBucket, until: Date): void {
    const instant = until.getTime();
    if (bucket.kind === 'pair') {
      remember(this.exhaustedUntilByPair, loginThrottlePairName(bucket), instant);
      return;
    }
    remember(this.exhaustedUntilByBucket, loginThrottleBucketName(bucket), instant);
  }

  isWindowExhausted(key: LoginAttemptKey, now: Date): boolean {
    const instant = now.getTime();
    const windows = [
      ...loginThrottleLockNames(key).map((name) => [this.exhaustedUntilByBucket, name] as const),
      [this.exhaustedUntilByPair, loginThrottlePairName(key)] as const,
    ];
    let exhausted = false;
    for (const [windowsUntil, name] of windows) {
      if (isExhausted(windowsUntil, name, instant)) {
        exhausted = true;
      }
    }
    return exhausted;
  }
}

/** Keeps the latest instant: a window stays exhausted while it still holds the limit. */
function remember(untilByWindow: Map<string, number>, name: string, instant: number): void {
  if ((untilByWindow.get(name) ?? 0) < instant) {
    untilByWindow.set(name, instant);
  }
}

/** Reads a window and forgets its mark when it cleared, so the next attempt counts. */
function isExhausted(untilByWindow: Map<string, number>, name: string, instant: number): boolean {
  const until = untilByWindow.get(name);
  if (until === undefined) {
    return false;
  }
  if (until <= instant) {
    untilByWindow.delete(name);
    return false;
  }
  return true;
}
