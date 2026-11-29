import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * S3, blocker V4: the deployment published the API port on the host, so a direct
 * caller arrived from the Docker gateway — an address inside the private ranges
 * Compose trusts — and could pick its own throttle bucket with `X-Real-IP`, or
 * spend another client's. Narrowing the CIDRs cannot fix that: the header is
 * forgeable by anyone who can reach a published port. The API therefore
 * publishes no host port and is reached through the panel's proxy only.
 *
 * The check reads `compose.yaml` structurally with no YAML dependency (the
 * repository has none): what matters is one indented key per service.
 */
const COMPOSE_PATH = join(__dirname, '../../../../../compose.yaml');

/**
 * Lines of the block of `service`: everything after its key, up to the first
 * line indented like a peer service. Blank lines and comments are dropped, so a
 * commented-out `ports:` counts as prose, not as a published port.
 */
function serviceBlock(source: string, service: string): string[] {
  const lines = source
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'));

  const start = lines.indexOf(`  ${service}:`);
  expect(start, `compose.yaml does not declare the ${service} service`).toBeGreaterThanOrEqual(0);

  const block: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const indent = line.length - line.trimStart().length;
    if (indent <= 2) {
      break;
    }
    block.push(line);
  }
  return block;
}

describe('compose.yaml deployment shape (S3)', () => {
  it('reads the compose file from the repository root', () => {
    expect(existsSync(COMPOSE_PATH), COMPOSE_PATH).toBe(true);
  });

  const apiBlock = (): string[] => serviceBlock(readFileSync(COMPOSE_PATH, 'utf8'), 'api');
  const trustedProxies = (): string =>
    apiBlock().find((line) => line.includes('IDENTITY_TRUSTED_PROXY_CIDRS:')) ?? '';

  it('publishes no host port for the api service', () => {
    // The assertion would pass on an empty block, so first prove this is the
    // real api service and not a sibling with a similar name.
    const api = apiBlock();
    expect(api).toContain('    image: mipyme-os-api');
    expect(api.filter((line) => /^\s+PORT: 3000$/.test(line))).toHaveLength(1);

    expect(api.filter((line) => /^\s+ports:/.test(line))).toEqual([]);
  });

  it('keeps the panel port published: it is the only HTTP entry point', () => {
    const web = serviceBlock(readFileSync(COMPOSE_PATH, 'utf8'), 'web');

    expect(web.filter((line) => /^\s+ports:/.test(line))).toEqual(['    ports:']);
  });

  it('keeps an explicitly empty trusted-proxy list empty', () => {
    const declaration = trustedProxies();
    expect(declaration).not.toBe('');

    // `${VAR-default}` keeps an explicit empty value empty (trust nobody);
    // `${VAR:-default}` falls back to the private ranges when `.env` sets it
    // empty, which is the state the README documents as "no proxy trusted".
    expect(declaration).toMatch(/\$\{IDENTITY_TRUSTED_PROXY_CIDRS-[^}]+\}/);
    expect(declaration).not.toMatch(/\$\{IDENTITY_TRUSTED_PROXY_CIDRS:-/);
  });

  it('still trusts the private Compose network by default, so nginx separates clients', () => {
    expect(trustedProxies()).toContain('10.0.0.0/8,172.16.0.0/12,192.168.0.0/16');
  });
});
