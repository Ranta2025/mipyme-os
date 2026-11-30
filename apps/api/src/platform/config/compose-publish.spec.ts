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

/** The value of a `KEY: value` line of a service block. */
function environmentValue(block: readonly string[], key: string): string {
  const line = block.find((candidate) => candidate.trim().startsWith(`${key}:`));
  expect(line, `falta ${key} en el servicio`).toBeDefined();
  return (line as string).slice((line as string).indexOf(':') + 1).trim();
}

describe('compose.yaml database roles (S24)', () => {
  const source = (): string => readFileSync(COMPOSE_PATH, 'utf8');

  it('connects the API with the limited login role, never with the owner', () => {
    const api = serviceBlock(source(), 'api');
    const databaseUrl = environmentValue(api, 'DATABASE_URL');

    expect(databaseUrl).toContain('${POSTGRES_APP_USER:-mipyme_app}');
    expect(databaseUrl).toContain('${POSTGRES_APP_PASSWORD:-mipyme_app}');
    // The owner of the schema must not be the role that serves requests: it owns
    // the audit trail and can disable its triggers (S24).
    expect(databaseUrl).not.toContain('POSTGRES_USER');
    expect(databaseUrl).not.toContain('POSTGRES_PASSWORD');
  });

  it('runs the migrations and the role step with the owner, so the API role never owns anything', () => {
    const migrate = serviceBlock(source(), 'migrate');

    expect(environmentValue(migrate, 'DATABASE_URL')).toContain('${POSTGRES_USER:-mipyme}');
    // Both names of the role are configuration: a deployment can rename it in
    // `.env` and the migrate step and the API follow the same values.
    expect(environmentValue(migrate, 'DATABASE_APP_USER')).toBe('${POSTGRES_APP_USER:-mipyme_app}');
    expect(environmentValue(migrate, 'DATABASE_APP_PASSWORD')).toBe(
      '${POSTGRES_APP_PASSWORD:-mipyme_app}',
    );
  });

  it('keeps every credential in a variable with a local default, so nothing is hardcoded', () => {
    for (const service of ['postgres', 'api', 'migrate']) {
      for (const line of serviceBlock(source(), service)) {
        const password = /^\s*[A-Z_]*PASSWORD[^:]*:\s*(.+)$/u.exec(line)?.[1];
        if (password !== undefined) {
          // Either `${VAR…}` or a URL built from one: a bare secret would ship in
          // the image and in every clone of the repository.
          expect(password, `${service}: ${line.trim()}`).toMatch(/\$\{/u);
        }
      }
    }
  });
});
