#!/usr/bin/env node
/**
 * S23 load probe: a burst of logins through the panel proxy.
 *
 * It is **not** part of the test suite and needs the shipped Compose stack
 * running (`docker compose up -d --build --wait`). Run it from the repository
 * root:
 *
 *   node scripts/load-login-burst.mjs
 *
 * The probe does three things, in this order:
 *
 * 1. a **small burst** (50 attempts by default) against one username with a wrong
 *    password, so the operator sees the shape of the answers before the real one;
 * 2. a **big burst** of `LOAD_TOTAL` attempts (3000 by default), fired at once,
 *    through the panel proxy — the only entry the delivery publishes (decision
 *    0006);
 * 3. while the big burst runs, **probes**: a session read with a real cookie and a
 *    login of another username, both measured. S23 asks for both to answer under
 *    5 seconds, and for the install to answer without 500s while the burst is
 *    being refused.
 *
 * Every answer is classified by status and timed; nothing prints a password, a
 * token or a response body. Requests are aborted after `LOAD_TIMEOUT_MS` and
 * bodies are discarded without being buffered, so 3000 in flight cost memory per
 * socket only. The process re-executes itself with `--max-old-space-size`, so a
 * forgotten flag cannot turn the probe into the outage it is measuring.
 *
 * Environment (all optional except the two credentials):
 *
 *   LOAD_BASE_URL            panel URL (default http://localhost:8180)
 *   LOAD_USERNAME            username the burst attacks
 *   LOAD_PASSWORD            wrong password the burst sends (default "probe-mala")
 *   LOAD_PROBE_USERNAME      another user, whose login must answer during the burst
 *   LOAD_PROBE_PASSWORD      that user's password
 *   LOAD_TOTAL               attempts of the big burst (default 3000)
 *   LOAD_SMALL               attempts of the first burst (default 50)
 *   LOAD_CONCURRENCY         in-flight requests of the big burst (default = total)
 *   LOAD_TIMEOUT_MS          per request timeout (default 15000)
 *   LOAD_PROBE_INTERVAL_MS   delay between probes during the burst (default 250)
 *   LOAD_MEMORY_CAP_MB       heap cap used when re-executing (default 256)
 *   LOAD_DRY_RUN=1           print the plan and exit without any request
 *
 * Exit code 1 when the burst produced a 5xx, when a probe took 5 s or more, or
 * when a session probe was not a 200. A 429 is a pass: that is the throttle
 * doing its job (S3, S24).
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import v8 from 'node:v8';

const SELF = fileURLToPath(import.meta.url);
const PROBE_DEADLINE_MS = 5_000;
const OK_STATUSES = new Set([200, 401, 429]);

/**
 * Re-executes this file with a bounded heap (S23). The flag can only be set when
 * the process starts, and a load probe that runs out of memory measures the
 * probe, not the install.
 */
function reexecWithMemoryCap() {
  if (process.env['LOAD_MEMORY_CAP_APPLIED'] === '1') {
    return;
  }
  const capMb = Number(process.env['LOAD_MEMORY_CAP_MB'] ?? 256);
  const child = spawnSync(
    process.execPath,
    [`--max-old-space-size=${Number.isFinite(capMb) && capMb > 0 ? capMb : 256}`, SELF, ...process.argv.slice(2)],
    { stdio: 'inherit', env: { ...process.env, LOAD_MEMORY_CAP_APPLIED: '1' } },
  );
  process.exit(child.status ?? 1);
}

reexecWithMemoryCap();

const config = {
  baseUrl: (process.env['LOAD_BASE_URL'] ?? 'http://localhost:8180').replace(/\/+$/u, ''),
  username: process.env['LOAD_USERNAME'] ?? 'ana',
  wrongPassword: process.env['LOAD_PASSWORD'] ?? 'probe-mala',
  probeUsername: process.env['LOAD_PROBE_USERNAME'] ?? '',
  probePassword: process.env['LOAD_PROBE_PASSWORD'] ?? '',
  total: Number(process.env['LOAD_TOTAL'] ?? 3000),
  small: Number(process.env['LOAD_SMALL'] ?? 50),
  concurrency: Number(process.env['LOAD_CONCURRENCY'] ?? process.env['LOAD_TOTAL'] ?? 3000),
  timeoutMs: Number(process.env['LOAD_TIMEOUT_MS'] ?? 15_000),
  probeIntervalMs: Number(process.env['LOAD_PROBE_INTERVAL_MS'] ?? 250),
  dryRun: process.env['LOAD_DRY_RUN'] === '1',
};

const LOGIN_PATH = '/api/v1/auth/login';
const SESSION_PATH = '/api/v1/auth/session';

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function once(path, { method = 'GET', body, cookie } = {}) {
  const startedAt = Date.now();
  try {
    const response = await fetch(`${config.baseUrl}${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(cookie === undefined ? {} : { cookie }),
      },
      signal: AbortSignal.timeout(config.timeoutMs),
    });
    // The body is never read: the answer is the status, and buffering 3000 of
    // them would measure the probe's heap (S23).
    await response.body?.cancel();
    const setCookie = response.headers.getSetCookie?.() ?? [];
    return {
      status: response.status,
      ms: Date.now() - startedAt,
      cookie: setCookie[0]?.split(';')[0] ?? undefined,
    };
  } catch (error) {
    return {
      status: 0,
      ms: Date.now() - startedAt,
      failure: error instanceof Error ? error.name : 'Error',
    };
  }
}

/** Fires `count` logins of `username` with at most `concurrency` in flight. */
async function burst(count, concurrency) {
  const results = [];
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, count)) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= count) {
        return;
      }
      results.push(
        await once(LOGIN_PATH, {
          method: 'POST',
          body: { username: config.username, password: config.wrongPassword },
        }),
      );
    }
  });
  await Promise.all(workers);
  return results;
}

function summarize(results) {
  const byStatus = new Map();
  for (const result of results) {
    const key = result.status === 0 ? `error:${result.failure ?? 'red'}` : String(result.status);
    byStatus.set(key, (byStatus.get(key) ?? 0) + 1);
  }
  const latencies = results.map((result) => result.ms).sort((left, right) => left - right);
  const at = (fraction) =>
    latencies.length === 0
      ? 0
      : latencies[Math.min(latencies.length - 1, Math.floor(fraction * latencies.length))];
  return {
    total: results.length,
    byStatus: Object.fromEntries([...byStatus.entries()].sort()),
    p50: at(0.5),
    p95: at(0.95),
    max: latencies.at(-1) ?? 0,
  };
}

function report(label, summary) {
  console.log(`\n${label}: ${summary.total} intentos`);
  for (const [status, count] of Object.entries(summary.byStatus)) {
    console.log(`  ${status.padEnd(12)} ${String(count).padStart(6)}`);
  }
  console.log(
    `  latencia ms: p50 ${summary.p50}, p95 ${summary.p95}, max ${summary.max}`,
  );
}

const plan = {
  baseUrl: config.baseUrl,
  username: config.username,
  smallBurst: config.small,
  bigBurst: config.total,
  concurrency: config.concurrency,
  probes: config.probeUsername === '' ? 'faltan LOAD_PROBE_*' : config.probeUsername,
};

if (config.dryRun) {
  console.log('LOAD DRY RUN, no se envía ninguna petición:');
  console.log(JSON.stringify(plan, null, 2));
  // Proof that the heap cap of S23 is in effect in this very process.
  console.log(
    `heap limit ${Math.round(v8.getHeapStatistics().heap_size_limit / (1024 * 1024))} MiB`,
  );
  process.exit(0);
}

console.log('S23: prueba de carga del ingreso a través del proxy del panel');
console.log(JSON.stringify(plan, null, 2));

let failed = false;

// 0. The probe session: S23 asks for session reads to keep answering during the
// burst, so a cookie of a real user is part of the probe and not optional.
if (config.probeUsername === '' || config.probePassword === '') {
  console.error(
    'Faltan LOAD_PROBE_USERNAME y LOAD_PROBE_PASSWORD: sin ellos no se puede medir la lectura de sesión de S23.',
  );
  process.exit(1);
}
const probeSignIn = await once(LOGIN_PATH, {
  method: 'POST',
  body: { username: config.probeUsername, password: config.probePassword },
});
if (probeSignIn.status !== 200 || probeSignIn.cookie === undefined) {
  console.error(
    `No se pudo iniciar sesión como sonda (estado ${probeSignIn.status}): revisá LOAD_PROBE_* y que el freno no esté agotado.`,
  );
  process.exit(1);
}
const probeCookie = probeSignIn.cookie;

// 1. A small burst first: its answers show whether the stack is up at all.
const small = summarize(await burst(config.small, config.small));
report(`Ráfaga pequeña de ${config.username}`, small);
if (Object.keys(small.byStatus).some((status) => status.startsWith('5') || status.startsWith('error'))) {
  console.error('La ráfaga pequeña ya trae 5xx o errores de red: se detiene aquí (S23).');
  process.exit(1);
}

// 2. The real burst, with the probes running while it is answered.
const probes = [];
let burstFinished = false;
const probeLoop = (async () => {
  while (!burstFinished) {
    const session = await once(SESSION_PATH, { cookie: probeCookie });
    probes.push({ kind: 'sesión', ...session });
    const login = await once(LOGIN_PATH, {
      method: 'POST',
      body: { username: config.probeUsername, password: config.probePassword },
    });
    probes.push({ kind: 'ingreso ajeno', ...login });
    await sleep(config.probeIntervalMs);
  }
})();

const big = summarize(await burst(config.total, config.concurrency));
burstFinished = true;
await probeLoop;
report(`Ráfaga grande de ${config.username}`, big);

// 3. The deadline and the status rules of S23.
const slowest = probes.reduce(
  (worst, probe) => (probe.ms > worst.ms ? probe : worst),
  { kind: 'ninguna', ms: 0, status: 0 },
);
const overDeadline = probes.filter((probe) => probe.ms >= PROBE_DEADLINE_MS);
const serverErrors = probes.filter((probe) => probe.status >= 500 || probe.status === 0);
const unwanted = probes.filter(
  (probe) => probe.kind === 'sesión' && probe.status !== 200,
);

console.log(
  `\nSondas durante la ráfaga: ${probes.length}, la más lenta ${slowest.ms} ms (${slowest.kind}, ${slowest.status})`,
);
if (overDeadline.length > 0) {
  console.error(`  ${overDeadline.length} sondas superaron los ${PROBE_DEADLINE_MS} ms de S23`);
  failed = true;
}
if (serverErrors.length > 0) {
  console.error(`  ${serverErrors.length} sondas con 5xx o error de red`);
  failed = true;
}
if (unwanted.length > 0) {
  console.error(`  ${unwanted.length} lecturas de sesión sin 200`);
  failed = true;
}

const bigStatuses = Object.keys(big.byStatus);
if (bigStatuses.some((status) => status.startsWith('5') || status.startsWith('error'))) {
  console.error('La ráfaga grande trajo 5xx o errores de red: S23 no se cumple.');
  failed = true;
}
for (const probe of probes) {
  if (probe.kind === 'ingreso ajeno' && !OK_STATUSES.has(probe.status)) {
    console.error(`Ingreso ajeno con estado inesperado ${probe.status}`);
    failed = true;
  }
}

console.log(failed ? '\nRESULTADO: falla (S23)' : '\nRESULTADO: pasa (S23)');
process.exit(failed ? 1 : 0);
