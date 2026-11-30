import { argon2, randomBytes } from 'node:crypto';
import type { Argon2Algorithm, Argon2Parameters } from 'node:crypto';
import type { PasswordHasher, PasswordHasherOptions } from '../domain/ports/password-hasher.port';

/**
 * argon2id password hasher on the `node:crypto` built-in (S6), available from
 * Node 24.7.0 — the floor `package.json` declares (S25).
 *
 * Parameters are the OWASP recommendation for argon2id (m=19456 KiB ≈ 19 MiB,
 * t=2, p=1) and the salt is 128 random bits per hash, so two users with the same
 * password never share a row. The stored string is the PHC form — algorithm,
 * version, parameters, salt and tag — which is why a hash written with other
 * parameters still verifies: verification reads the parameters from the string
 * instead of assuming the current ones.
 *
 * `scrypt` was not used: argon2id is what OWASP recommends first and Node ships it
 * in the standard library, so no native dependency is needed.
 */
const ALGORITHM: Argon2Algorithm = 'argon2id';
const ARGON2_VERSION = 19;
const SALT_BYTES = 16;
const TAG_BYTES = 32;

export const OWASP_ARGON2ID = {
  memoryKib: 19_456,
  passes: 2,
  parallelism: 1,
} as const;

interface ParsedHash {
  readonly memoryKib: number;
  readonly passes: number;
  readonly parallelism: number;
  readonly salt: Buffer;
  readonly tag: Buffer;
}

function deriveKey(parameters: Argon2Parameters): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2(ALGORITHM, parameters, (error, derivedKey) => {
      if (error !== null) {
        reject(error);
        return;
      }
      resolve(derivedKey);
    });
  });
}

/** `$argon2id$v=19$m=19456,t=2,p=1$<salt>$<tag>`, base64 without padding. */
function encode(parameters: ParsedHash): string {
  const salt = parameters.salt.toString('base64').replace(/=+$/u, '');
  const tag = parameters.tag.toString('base64').replace(/=+$/u, '');
  return (
    `$${ALGORITHM}$v=${ARGON2_VERSION}` +
    `$m=${parameters.memoryKib},t=${parameters.passes},p=${parameters.parallelism}` +
    `$${salt}$${tag}`
  );
}

function parse(passwordHash: string): ParsedHash | undefined {
  const parts = passwordHash.split('$');
  if (parts.length !== 6 || parts[0] !== '') {
    return undefined;
  }
  const [, algorithm, version, costs, salt, tag] = parts;
  if (algorithm !== ALGORITHM || version !== `v=${ARGON2_VERSION}` || costs === undefined) {
    return undefined;
  }
  const match = /^m=(\d+),t=(\d+),p=(\d+)$/u.exec(costs);
  if (match === null || salt === undefined || tag === undefined) {
    return undefined;
  }
  const [, memoryKib, passes, parallelism] = match;
  if (memoryKib === undefined || passes === undefined || parallelism === undefined) {
    return undefined;
  }
  const saltBytes = Buffer.from(salt, 'base64');
  const tagBytes = Buffer.from(tag, 'base64');
  if (saltBytes.length === 0 || tagBytes.length === 0) {
    return undefined;
  }
  return {
    memoryKib: Number(memoryKib),
    passes: Number(passes),
    parallelism: Number(parallelism),
    salt: saltBytes,
    tag: tagBytes,
  };
}

export class NodeArgon2PasswordHasher implements PasswordHasher {
  async hash(password: string, options: PasswordHasherOptions = {}): Promise<string> {
    const memoryKib = options.memoryKib ?? OWASP_ARGON2ID.memoryKib;
    const passes = options.passes ?? OWASP_ARGON2ID.passes;
    const parallelism = options.parallelism ?? OWASP_ARGON2ID.parallelism;
    const salt = randomBytes(SALT_BYTES);

    const tag = await deriveKey({
      message: password,
      nonce: salt,
      parallelism,
      tagLength: TAG_BYTES,
      memory: memoryKib,
      passes,
    });

    return encode({ memoryKib, passes, parallelism, salt, tag });
  }

  async verify(passwordHash: string, password: string): Promise<boolean> {
    const parsed = parse(passwordHash);
    if (parsed === undefined) {
      return false;
    }
    const tag = await deriveKey({
      message: password,
      nonce: parsed.salt,
      parallelism: parsed.parallelism,
      tagLength: parsed.tag.length,
      memory: parsed.memoryKib,
      passes: parsed.passes,
    });

    // Same length by construction; a plain comparison of the derived tags is
    // enough because the compared value is the candidate's own hash.
    return tag.length === parsed.tag.length && tag.equals(parsed.tag);
  }
}
