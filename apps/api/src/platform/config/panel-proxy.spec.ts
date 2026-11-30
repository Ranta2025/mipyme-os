import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * S34: after the `api` container is replaced, the panel proxy must reach the new
 * one without restarting `web`.
 *
 * nginx resolves a `proxy_pass` host **once**, when it loads the configuration.
 * A literal `proxy_pass http://api:3000` therefore keeps dialing the IP address
 * of the container that existed at boot; after `docker compose up -d` recreates
 * `api` with a new address, every request fails with 502 until `web` restarts.
 *
 * The fix is the standard nginx form: a `resolver` (the Docker embedded DNS) plus
 * a `proxy_pass` whose upstream is a variable, which makes nginx resolve the name
 * at request time and honour the short TTL of Compose's DNS. The file is checked
 * structurally because no nginx binary is required to prove it.
 *
 * The proxy stays the panel's only door to the API: it keeps setting
 * `X-Real-IP`, which is what the login throttle of S3 counts.
 */
const NGINX_PATH = join(__dirname, '../../../../web/nginx.conf');

function nginxConfig(): string {
  expect(existsSync(NGINX_PATH), NGINX_PATH).toBe(true);
  return readFileSync(NGINX_PATH, 'utf8');
}

/** The directives of the config, comments removed and whitespace collapsed. */
function directives(): string[] {
  return nginxConfig()
    .split('\n')
    .map((line) => line.replace(/#.*$/u, '').trim())
    .filter((line) => line !== '');
}

function directive(pattern: RegExp): string | undefined {
  return directives().find((line) => pattern.test(line));
}

describe('panel proxy to the API (S34)', () => {
  it('resolves Compose service names at runtime, so a replaced api is reached', () => {
    // Docker's embedded DNS on a user-defined network; `valid` keeps a stale
    // address for a few seconds at most instead of for the life of the container.
    const resolver = directive(/^resolver\s/);
    expect(resolver, 'falta la directiva resolver').toBeDefined();
    expect(resolver).toContain('127.0.0.11');
    expect(resolver).toMatch(/valid=\d+s/);
    expect(resolver).toContain('ipv6=off');
  });

  it('proxies through a variable so the name is looked up per request', () => {
    const proxyPass = directive(/^proxy_pass\s/);
    expect(proxyPass, 'falta proxy_pass').toBeDefined();
    // A literal upstream is resolved once at boot; the variable form is what
    // re-resolves it when the api container is recreated with another address.
    expect(proxyPass).toMatch(/proxy_pass\s+\S*\$[A-Za-z_]/u);
    expect(proxyPass).toContain('$api_upstream');

    // With a variable in `proxy_pass`, nginx stops appending the request URI, so
    // the path and the query string have to be passed explicitly or every call
    // lands on `/`.
    expect(proxyPass).toContain('$request_uri');
  });

  it('keeps the Compose service name and port of the upstream', () => {
    const upstream = directive(/^set\s+\$api_upstream\s/);
    expect(upstream, 'falta la variable del upstream').toBeDefined();
    expect(upstream).toContain('api:3000');
  });

  it('keeps the client address header the login throttle counts (S3)', () => {
    expect(directive(/^proxy_set_header\s+X-Real-IP\s/)).toBe(
      'proxy_set_header X-Real-IP $remote_addr;',
    );
    expect(directive(/^proxy_set_header\s+Host\s/)).toBe('proxy_set_header Host $http_host;');
    expect(directive(/^proxy_http_version\s/)).toBe('proxy_http_version 1.1;');
  });

  it('still forwards every /api/ path and keeps the panel as the only entry', () => {
    // The location block the directives above belong to.
    const location = directive(/^location\s+\/api\//);
    expect(location, 'falta el bloque /api/').toBeDefined();
    // No literal upstream left behind anywhere in the file: the two forms must
    // not compete, and a leftover literal would win in another location block.
    expect(directives().filter((line) => /proxy_pass\s+https?:\/\/[^$]/u.test(line))).toEqual([]);
  });
});
