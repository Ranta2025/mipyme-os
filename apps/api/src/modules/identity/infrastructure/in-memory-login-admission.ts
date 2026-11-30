import type {
  LoginAdmission,
  LoginAdmissionRepository,
} from '../application/ports/login-admission.repository';
import type { LoginAttemptKey } from '../application/ports/login-throttle.repository';
import { loginThrottleLockNames } from '../domain/login-throttle';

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
 */
export class InMemoryLoginAdmission implements LoginAdmissionRepository {
  private readonly inFlightByBucket = new Map<string, number>();
  private readonly exhaustedUntilByBucket = new Map<string, number>();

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

  markWindowExhausted(key: LoginAttemptKey, until: Date): void {
    const instant = until.getTime();
    for (const name of loginThrottleLockNames(key)) {
      // Keep the latest instant: a bucket stays exhausted while the window that
      // holds the limit is still open.
      if ((this.exhaustedUntilByBucket.get(name) ?? 0) < instant) {
        this.exhaustedUntilByBucket.set(name, instant);
      }
    }
  }

  isWindowExhausted(key: LoginAttemptKey, now: Date): boolean {
    const instant = now.getTime();
    let exhausted = false;
    for (const name of loginThrottleLockNames(key)) {
      const until = this.exhaustedUntilByBucket.get(name);
      if (until === undefined) {
        continue;
      }
      if (until <= instant) {
        // The window cleared: forget the mark, so the next attempt counts again.
        this.exhaustedUntilByBucket.delete(name);
        continue;
      }
      exhausted = true;
    }
    return exhausted;
  }
}
