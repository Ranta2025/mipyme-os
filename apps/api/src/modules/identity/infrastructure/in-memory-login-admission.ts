import type {
  LoginAdmission,
  LoginAdmissionRepository,
} from '../application/ports/login-admission.repository';
import type { LoginAttemptKey } from '../application/ports/login-throttle.repository';
import { loginThrottleLockNames } from '../domain/login-throttle';

/**
 * Admission slots of one API process (S23).
 *
 * A `Map` of counters keyed by the same names the database locks use, so the
 * username bucket and the address bucket are the same pair on both sides. The
 * operations are synchronous, so a check-then-increment is atomic in the event
 * loop: no `await` between reading the counter and writing it, which is what
 * makes a parallel burst of requests reserve slots without racing.
 *
 * Nothing here is business state. If the process dies the map dies with it, and
 * the only consequence is that a burst in the new process starts with free slots;
 * the limit itself is counted in the audit trail (S3, S24).
 */
export class InMemoryLoginAdmission implements LoginAdmissionRepository {
  private readonly inFlightByBucket = new Map<string, number>();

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
}
