import type { PasswordHasher, PasswordHasherOptions } from '../domain/ports/password-hasher.port';

/**
 * Bounded concurrency in front of the password hasher (S23).
 *
 * argon2id is deliberately expensive — ~19 MiB and ~100 ms per call — so a burst
 * that reached it unmetered would multiply both CPU time and memory. This
 * decorator admits at most `limit` hashes and verifications at once on this
 * process and queues the rest **in memory**: a queued attempt waits without a
 * database transaction and without a pooled connection, which is what S23 asks
 * for.
 *
 * The slot is handed over, not released and re-taken: `release` wakes the next
 * waiter with the slot already counted, so the running count never exceeds the
 * limit between two calls. It is a wrapper and not part of the argon2 adapter so
 * any hasher keeps the same bound, and so the unit tests can prove the queue with
 * a stand-in.
 */
export const DEFAULT_PASSWORD_HASHER_CONCURRENCY = 4;

export class BoundedPasswordHasher implements PasswordHasher {
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(
    private readonly inner: PasswordHasher,
    private readonly limit: number = DEFAULT_PASSWORD_HASHER_CONCURRENCY,
  ) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError(`El límite de hashes simultáneos debe ser un entero positivo: ${limit}`);
    }
  }

  async hash(password: string, options?: PasswordHasherOptions): Promise<string> {
    return await this.withSlot(async () => await this.inner.hash(password, options));
  }

  async verify(passwordHash: string, password: string): Promise<boolean> {
    return await this.withSlot(async () => await this.inner.verify(passwordHash, password));
  }

  private async withSlot<T>(work: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await work();
    } finally {
      this.release();
    }
  }

  private async acquire(): Promise<void> {
    if (this.active < this.limit) {
      this.active += 1;
      return;
    }
    // The waiting promise resolves when a finishing call hands its slot over, so
    // `active` is not incremented here.
    await new Promise<void>((resolve) => {
      this.waiting.push(resolve);
    });
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next !== undefined) {
      next();
      return;
    }
    this.active -= 1;
  }
}
