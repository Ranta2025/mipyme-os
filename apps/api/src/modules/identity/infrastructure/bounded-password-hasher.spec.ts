import { describe, expect, it } from 'vitest';
import type { PasswordHasher } from '../domain/ports/password-hasher.port';
import {
  BoundedPasswordHasher,
  DEFAULT_PASSWORD_HASHER_CONCURRENCY,
} from './bounded-password-hasher';

/**
 * S23: password hashing runs with bounded concurrency.
 *
 * The real argon2 adapter is metered by a wrapper; these tests prove the wrapper
 * with a controllable stand-in, which is the only way to observe the queue: the
 * work stays pending until the test releases it.
 */
interface Slot {
  resolve(value: string | boolean): void;
  reject(error: Error): void;
}

function controllableHasher(): {
  hasher: PasswordHasher;
  pending: Slot[];
  maxActive(): number;
  active(): number;
} {
  let active = 0;
  let maxActive = 0;
  const pending: Slot[] = [];

  function enter<T>(): Promise<T> {
    active += 1;
    maxActive = Math.max(maxActive, active);
    return new Promise<T>((resolve, reject) => {
      pending.push({
        resolve: (value) => {
          active -= 1;
          resolve(value as T);
        },
        reject: (error) => {
          active -= 1;
          reject(error);
        },
      });
    });
  }

  const hasher: PasswordHasher = {
    hash: () => enter<string>(),
    verify: () => enter<boolean>(),
  };

  return {
    hasher,
    pending,
    maxActive: () => maxActive,
    active: () => active,
  };
}

/** Lets the wrappers reach their inner call before the test looks at the queue. */
async function tick(times = 5): Promise<void> {
  for (let turn = 0; turn < times; turn += 1) {
    await Promise.resolve();
  }
}

describe('BoundedPasswordHasher (S23)', () => {
  it('never runs more hashes at once than its limit', async () => {
    const controlled = controllableHasher();
    const hasher = new BoundedPasswordHasher(controlled.hasher, 2);

    const calls = [
      hasher.hash('uno'),
      hasher.hash('dos'),
      hasher.hash('tres'),
      hasher.hash('cuatro'),
    ];
    await tick();

    expect(controlled.active()).toBe(2);
    expect(controlled.maxActive()).toBe(2);
    // Two of the four are queued in memory, with no work running for them.
    expect(controlled.pending).toHaveLength(2);

    for (const slot of controlled.pending.splice(0)) {
      slot.resolve('hash');
    }
    await tick();
    expect(controlled.maxActive()).toBe(2);

    for (const slot of controlled.pending.splice(0)) {
      slot.resolve('hash');
    }
    await expect(Promise.all(calls)).resolves.toEqual(['hash', 'hash', 'hash', 'hash']);
    expect(controlled.maxActive()).toBe(2);
  });

  it('shares the limit between hashing and verification, releasing the slot when one fails', async () => {
    const controlled = controllableHasher();
    const hasher = new BoundedPasswordHasher(controlled.hasher, 1);

    const failing = hasher.verify('hash', 'clave');
    await tick();
    const queued = hasher.hash('otra');
    await tick();
    expect(controlled.active()).toBe(1);
    expect(controlled.pending).toHaveLength(1);

    controlled.pending.shift()?.reject(new Error('argon2 falló'));
    await expect(failing).rejects.toThrow('argon2 falló');

    await tick();
    expect(controlled.active()).toBe(1);
    controlled.pending.shift()?.resolve('hash');
    await expect(queued).resolves.toBe('hash');
    expect(controlled.maxActive()).toBe(1);
  });

  it('keeps the default bound small and positive', () => {
    expect(DEFAULT_PASSWORD_HASHER_CONCURRENCY).toBeGreaterThanOrEqual(1);
    expect(DEFAULT_PASSWORD_HASHER_CONCURRENCY).toBeLessThanOrEqual(4);
  });
});
