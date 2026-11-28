/** @type {import('dependency-cruiser').IConfiguration} */

/**
 * Hexagonal boundaries for the API (architecture-scaling skill,
 * references/typescript-nestjs.md):
 *
 *   interface -> application -> domain
 *   infrastructure -> application, domain
 *
 * Every rule is written against folder paths that may not exist yet, so it
 * passes on an empty tree and starts enforcing the moment a file lands in the
 * folder. A layer folder is optional (`modules/<feature>/domain/`) and the
 * module segment is optional too, so a flat `apps/api/src/domain/` is covered.
 *
 * `scripts/check-arch-fixtures.mjs` proves every rule below rejects a broken
 * fixture tree; a rule with no fixture fails that check.
 */
const LAYER = (layers) => `^(?:apps/api/src/modules/[^/]+/|apps/api/src/)(?:${layers})/`;

/** Domain and application code is plain TypeScript: no framework, no I/O. */
const CORE =
  '^(?:apps/api/src/kernel/|apps/api/src/modules/[^/]+/(?:domain|application)/|apps/api/src/(?:domain|application)/)';

/** Adapters (database, HTTP, logging, config) that only the outer layers may use. */
const PLATFORM = '^apps/api/src/platform/';

/** Frameworks, HTTP servers/clients, ORMs and database drivers. */
const FRAMEWORK_PACKAGES = [
  '@nestjs/',
  'express',
  'fastify',
  'koa',
  'hono',
  'axios',
  'node-fetch',
  'undici',
  'got',
  'superagent',
  'pg',
  'postgres',
  'mysql',
  'mysql2',
  'better-sqlite3',
  'sqlite3',
  'typeorm',
  '@mikro-orm/',
  '@prisma/',
  'prisma',
  'sequelize',
  'knex',
  'mongoose',
  'mongodb',
  'drizzle-orm',
  'ioredis',
  'redis',
].join('|');

module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'A cycle hides a missing abstraction; break it with a small interface.',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-api-to-web',
      severity: 'error',
      comment: 'apps never import another app; shared code lives in packages/.',
      from: { path: '^apps/api/' },
      to: { path: '^apps/web/' },
    },
    {
      name: 'no-web-to-api',
      severity: 'error',
      comment: 'apps never import another app; shared code lives in packages/.',
      from: { path: '^apps/web/' },
      to: { path: '^apps/api/' },
    },
    {
      name: 'api-domain-imports-nothing-outward',
      severity: 'error',
      comment:
        'The domain is the innermost layer: it imports no application, adapter or entry point.',
      from: { path: LAYER('domain') },
      to: { path: LAYER('application|infrastructure|interface') },
    },
    {
      name: 'api-application-imports-inward-only',
      severity: 'error',
      comment:
        'Use cases depend on the domain and their own ports, never on adapters or controllers.',
      from: { path: LAYER('application') },
      to: { path: LAYER('infrastructure|interface') },
    },
    {
      name: 'api-infrastructure-imports-inward-only',
      severity: 'error',
      comment: 'Driven adapters implement ports and use the domain; they never call a controller.',
      from: { path: LAYER('infrastructure') },
      to: { path: LAYER('interface') },
    },
    {
      name: 'api-interface-imports-inward-only',
      severity: 'error',
      comment:
        'Controllers and jobs call use cases; reaching into an adapter skips the application layer.',
      from: { path: LAYER('interface') },
      to: { path: LAYER('infrastructure') },
    },
    {
      name: 'no-framework-in-core',
      severity: 'error',
      comment:
        'domain, application and kernel are plain TypeScript: no @nestjs/*, HTTP or ORM/driver packages.',
      from: { path: CORE },
      to: { path: `(^|/)node_modules/(?:${FRAMEWORK_PACKAGES})` },
    },
    {
      name: 'api-kernel-imports-no-modules',
      severity: 'error',
      comment:
        'The kernel is the innermost core: features depend on it, never the other way around.',
      from: { path: '^apps/api/src/kernel/' },
      to: { path: '^apps/api/src/modules/' },
    },
    {
      name: 'api-core-imports-no-platform',
      severity: 'error',
      comment:
        'domain, application and kernel declare ports; the platform adapters implement them outward.',
      from: { path: CORE },
      to: { path: PLATFORM },
    },
    {
      name: 'api-module-internals-are-private',
      severity: 'error',
      comment:
        'Another feature is reachable only through modules/<feature>/index.ts; no deep cross-module imports.',
      from: { path: '^apps/api/src/modules/([^/]+)/' },
      to: {
        path: '^apps/api/src/modules/(?!$1/)[^/]+/.+',
        pathNot: '^apps/api/src/modules/[^/]+/index\\.ts$',
      },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    // node_modules stays out of `exclude`: the resolved path of an npm import is
    // what `no-framework-in-core` matches, and excluding it hides the dependency.
    exclude: { path: '(^|/)(dist|coverage)/' },
    tsPreCompilationDeps: true,
    combinedDependencies: false,
    reporterOptions: {
      dot: { collapsePattern: 'node_modules/(?:@[^/]+/[^/]+|[^/]+)' },
    },
  },
};
