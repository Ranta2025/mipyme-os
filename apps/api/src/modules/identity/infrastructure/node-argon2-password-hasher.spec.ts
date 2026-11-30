import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NodeArgon2PasswordHasher } from './node-argon2-password-hasher';

/**
 * S6: argon2id with the OWASP parameters (m=19456 KiB, t=2, p=1) and a random
 * 128-bit salt per hash. The stored string carries its own parameters, so a hash
 * written with older parameters still verifies after an upgrade.
 */
describe('NodeArgon2PasswordHasher', () => {
  const hasher = new NodeArgon2PasswordHasher();
  const password = 'clave-segura-123';

  it('hashes with argon2id and the OWASP parameters', async () => {
    const hash = await hasher.hash(password);

    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/);
    expect(hash).not.toContain(password);
  });

  it('verifies the right password and rejects another', async () => {
    const hash = await hasher.hash(password);

    await expect(hasher.verify(hash, password)).resolves.toBe(true);
    await expect(hasher.verify(hash, `${password}x`)).resolves.toBe(false);
    await expect(hasher.verify(hash, '')).resolves.toBe(false);
  });

  it('salts every hash, so the same password never produces the same row', async () => {
    const first = await hasher.hash(password);
    const second = await hasher.hash(password);

    expect(first).not.toBe(second);
    await expect(hasher.verify(first, password)).resolves.toBe(true);
    await expect(hasher.verify(second, password)).resolves.toBe(true);
  });

  it('verifies a hash written with other parameters instead of failing', async () => {
    const legacy = await hasher.hash(password, { memoryKib: 8192, passes: 1, parallelism: 1 });

    expect(legacy).toMatch(/^\$argon2id\$v=19\$m=8192,t=1,p=1\$/);
    await expect(hasher.verify(legacy, password)).resolves.toBe(true);
  });

  it('answers false for a malformed stored hash instead of throwing', async () => {
    await expect(hasher.verify('no-es-un-hash', password)).resolves.toBe(false);
    await expect(hasher.verify('$argon2id$v=19$m=otro$$', password)).resolves.toBe(false);
  });

  /**
   * S25: the hasher uses `node:crypto`'s argon2, which exists from Node 24.7.0
   * (`@since v24.7.0` in the Node types). `package.json` must not promise a
   * runtime the API cannot start on; `engines` is the floor, while `.nvmrc` and
   * the image pin the version that actually ships.
   */
  it('declares a Node floor the built-in argon2 needs (S25)', () => {
    const manifest = JSON.parse(
      readFileSync(join(__dirname, '../../../../../../package.json'), 'utf8'),
    ) as { engines?: { node?: string } };

    const floor = /^>=(\d+)\.(\d+)$/u.exec(manifest.engines?.node ?? '');
    expect(manifest.engines?.node).toMatch(/^>=\d+\.\d+$/u);
    const major = Number(floor?.[1]);
    const minor = Number(floor?.[2]);
    // 24.7 is the first release with `crypto.argon2`; anything below it cannot run.
    expect(major * 1_000 + minor).toBeGreaterThanOrEqual(24 * 1_000 + 7);
    expect(manifest.engines?.node).not.toBe('>=22.12');
  });
});
