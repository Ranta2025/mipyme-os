/**
 * The Compose wiring of S44, S45 and S49, read from `compose.yaml` as text (the
 * repository has no YAML dependency and `compose-publish.spec.ts` does the same).
 *
 * What matters: the backup service runs the server image with the versioned
 * scripts and no published port, its folder comes from `BACKUP_DIR`, the status
 * volume reaches the API read-only at `BACKUP_STATUS_PATH`, the restore service
 * exists but is never started by `up`, and every credential is a variable.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import * as h from './helpers.mjs';

const COMPOSE_PATH = join(h.scriptsDir(), '../../compose.yaml');

/** Lines of the block of `service`, without blank lines and comments. */
function serviceBlock(source, service) {
  const lines = source
    .split('\n')
    .map((line) => line.replace(/\r$/u, ''))
    .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'));

  const start = lines.indexOf(`  ${service}:`);
  assert.ok(start >= 0, `compose.yaml does not declare the ${service} service`);

  const block = [];
  for (const line of lines.slice(start + 1)) {
    const indent = line.length - line.trimStart().length;
    if (indent <= 2) {
      break;
    }
    block.push(line);
  }
  return block;
}

const source = () => readFileSync(COMPOSE_PATH, 'utf8');

describe('compose.yaml backup service (S44, S45)', () => {
  const backup = () => serviceBlock(source(), 'backup');

  it('uses the PostgreSQL server image and the versioned loop, not a command line', () => {
    assert.ok(backup().includes('    image: postgres:18-alpine'));
    assert.ok(
      backup().some(
        (line) => line.trim() === "entrypoint: ['/bin/sh', '/opt/mipyme-backup/backup-loop.sh']",
      ),
    );
    assert.deepEqual(
      backup().filter((line) => /^\s+command:/u.test(line)),
      [],
    );
  });

  it('publishes no port and restarts itself, so a failure never hides the last backup', () => {
    assert.deepEqual(
      backup().filter((line) => /^\s+ports:/u.test(line)),
      [],
    );
    assert.ok(backup().includes('    restart: unless-stopped'));
  });

  it('waits for the migrations, so the first dump is of the real schema', () => {
    const depends = backup().findIndex((line) => line.trim() === 'depends_on:');
    assert.ok(depends >= 0);
    assert.ok(
      backup()
        .slice(depends)
        .some((line) => line.trim() === 'migrate:'),
    );
    assert.ok(
      backup()
        .slice(depends)
        .some((line) => line.trim() === 'condition: service_completed_successfully'),
    );
  });

  it('writes into BACKUP_DIR and keeps the status file in its own volume', () => {
    const volumes = backup().filter((line) => /^\s+- /u.test(line));
    assert.ok(volumes.some((line) => line.trim().endsWith('${BACKUP_DIR:-./backups}:/backups')));
    assert.ok(volumes.some((line) => line.trim().endsWith('backup-status:/backup-status')));
    assert.ok(
      volumes.some((line) => line.trim().endsWith('./scripts/backup:/opt/mipyme-backup:ro')),
    );
    assert.ok(
      backup().some((line) => line.trim() === 'BACKUP_STATUS_PATH: /backup-status/status.json'),
    );
  });

  it('takes every credential from a variable with a local default', () => {
    for (const service of ['backup', 'restore']) {
      for (const line of serviceBlock(source(), service)) {
        const password = /^\s*[A-Z_]*PASSWORD:\s*(.+)$/u.exec(line)?.[1];
        if (password !== undefined) {
          assert.match(password, /^\$\{/u, `${service}: ${line.trim()}`);
        }
      }
    }
    assert.ok(backup().some((line) => line.trim() === 'PGUSER: ${POSTGRES_USER:-mipyme}'));
  });
});

describe('compose.yaml restore service (S49)', () => {
  const restore = () => serviceBlock(source(), 'restore');

  it('exists in the tools profile, so `up` never starts it', () => {
    assert.ok(restore().some((line) => line.trim() === "profiles: ['tools']"));
    assert.ok(
      restore().some(
        (line) => line.trim() === "entrypoint: ['/bin/sh', '/opt/mipyme-backup/restore.sh']",
      ),
    );
  });

  it('writes the pre-restore copy into the same folder and publishes no port', () => {
    assert.deepEqual(
      restore().filter((line) => /^\s+ports:/u.test(line)),
      [],
    );
    assert.ok(restore().some((line) => line.trim().endsWith('${BACKUP_DIR:-./backups}:/backups')));
  });
});

describe('compose.yaml status volume (S48, S51)', () => {
  it('declares the named volume and mounts it read-only in the API', () => {
    const api = serviceBlock(source(), 'api');

    assert.ok(api.some((line) => line.trim() === 'BACKUP_STATUS_PATH: /backup-status/status.json'));
    assert.ok(api.some((line) => line.trim() === '- backup-status:/backup-status:ro'));
    assert.match(source(), /^ {2}backup-status:$/mu);
    // The API never sees the dumps: the backup folder is mounted in `backup`
    // and `restore` only.
    assert.equal(api.filter((line) => line.includes('${BACKUP_DIR:-')).length, 0);
  });
});
