#!/usr/bin/env node
/**
 * Self-test for the architecture boundaries declared in `.dependency-cruiser.cjs`.
 *
 * Why: a boundary rule that never provokes a failure is decoration. Every rule
 * in the configuration must reject a deliberately broken fixture tree, and the
 * legal shapes must stay clean. The real configuration is loaded here, so a
 * rule that is deleted, renamed or weakened fails this check.
 *
 * Fixtures are written to the OS temp directory (never into the repository) and
 * removed in the `finally` block. Each tree is cruised with the real rule set,
 * sequentially, with a hard deadline so the check can never hang a pipeline.
 */
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cruise } from 'dependency-cruiser';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_PATH = path.join(REPO_ROOT, '.dependency-cruiser.cjs');
/** Hard budget for the whole self-test: fixtures are tiny, this only guards hangs. */
const DEADLINE_MS = 55_000;

const require = createRequire(import.meta.url);
const config = require(CONFIG_PATH);
const forbiddenRules = config.forbidden ?? [];

/** NestJS module that proves a forbidden direction: domain -> application. */
const SALES_DOMAIN_ORDER = [
  "import { charge } from '../application/charge';",
  '',
  'export const total = (): number => charge();',
  '',
].join('\n');

/** package.json body for the stub packages used by the framework fixture. */
const STUB_PACKAGE = (name) => `${JSON.stringify({ name, version: '0.0.0', main: 'index.js' })}\n`;

const CASES = [
  {
    name: 'no-circular',
    intent: 'two modules importing each other are reported as a cycle',
    files: {
      'apps/api/src/modules/sales/application/a.ts': [
        "import { b } from './b';",
        '',
        'export const a = (): number => b() + 1;',
        '',
      ].join('\n'),
      'apps/api/src/modules/sales/application/b.ts': [
        "import { a } from './a';",
        '',
        'export const b = (): number => a() + 1;',
        '',
      ].join('\n'),
    },
    expectRules: ['no-circular'],
  },
  {
    name: 'no-api-to-web',
    intent: 'the API may not import the web app',
    files: {
      'apps/api/src/main.ts': [
        "import { webApp } from '../../web/src/index';",
        '',
        'export const boot = (): string => webApp;',
        '',
      ].join('\n'),
      'apps/web/src/index.ts': ["export const webApp = 'web';", ''].join('\n'),
    },
    expectRules: ['no-api-to-web'],
  },
  {
    name: 'no-web-to-api',
    intent: 'the web app may not import the API',
    files: {
      'apps/web/src/index.ts': [
        "import { boot } from '../../api/src/main';",
        '',
        'export const webApp = boot();',
        '',
      ].join('\n'),
      'apps/api/src/main.ts': ["export const boot = (): string => 'api';", ''].join('\n'),
    },
    expectRules: ['no-web-to-api'],
  },
  {
    name: 'api-domain-imports-nothing-outward',
    intent: 'domain -> application is invisible from the domain layer',
    files: {
      'apps/api/src/modules/sales/domain/order.ts': SALES_DOMAIN_ORDER,
      'apps/api/src/modules/sales/application/charge.ts': [
        'export const charge = (): number => 1;',
        '',
      ].join('\n'),
    },
    expectRules: ['api-domain-imports-nothing-outward'],
  },
  {
    name: 'api-application-imports-inward-only',
    intent: 'application -> infrastructure is a reversed dependency',
    files: {
      'apps/api/src/modules/sales/application/charge.ts': [
        "import { save } from '../infrastructure/repository';",
        '',
        'export const charge = (): number => save();',
        '',
      ].join('\n'),
      'apps/api/src/modules/sales/infrastructure/repository.ts': [
        'export const save = (): number => 1;',
        '',
      ].join('\n'),
    },
    expectRules: ['api-application-imports-inward-only'],
  },
  {
    name: 'api-infrastructure-imports-inward-only',
    intent: 'infrastructure -> interface is a reversed dependency',
    files: {
      'apps/api/src/modules/sales/infrastructure/repository.ts': [
        "import { handle } from '../interface/controller';",
        '',
        'export const save = (): number => handle();',
        '',
      ].join('\n'),
      'apps/api/src/modules/sales/interface/controller.ts': [
        'export const handle = (): number => 1;',
        '',
      ].join('\n'),
    },
    expectRules: ['api-infrastructure-imports-inward-only'],
  },
  {
    name: 'api-interface-imports-inward-only',
    intent: 'interface -> infrastructure skips the application layer',
    files: {
      'apps/api/src/modules/sales/interface/controller.ts': [
        "import { save } from '../infrastructure/repository';",
        '',
        'export const handle = (): number => save();',
        '',
      ].join('\n'),
      'apps/api/src/modules/sales/infrastructure/repository.ts': [
        'export const save = (): number => 1;',
        '',
      ].join('\n'),
    },
    expectRules: ['api-interface-imports-inward-only'],
  },
  {
    name: 'api-kernel-imports-no-modules',
    intent: 'the kernel is the innermost core and never reaches into a feature module',
    files: {
      'apps/api/src/kernel/money.ts': [
        "import { total } from '../modules/sales/domain/order';",
        '',
        'export const amount = (): number => total();',
        '',
      ].join('\n'),
      'apps/api/src/modules/sales/domain/order.ts': [
        'export const total = (): number => 1;',
        '',
      ].join('\n'),
    },
    expectRules: ['api-kernel-imports-no-modules'],
  },
  {
    name: 'no-framework-in-core',
    intent: 'domain, application and kernel stay free of frameworks, HTTP and ORM code',
    files: {
      // Hermetic package stubs: the rule matches the resolved npm path, so the
      // fixture does not depend on what is installed in the repository.
      'node_modules/@nestjs/common/package.json': STUB_PACKAGE('@nestjs/common'),
      'node_modules/@nestjs/common/index.js': 'module.exports = { Module: class {} };\n',
      'node_modules/@nestjs/core/package.json': STUB_PACKAGE('@nestjs/core'),
      'node_modules/@nestjs/core/index.js': 'module.exports = { NestFactory: class {} };\n',
      'node_modules/express/package.json': STUB_PACKAGE('express'),
      'node_modules/express/index.js': 'module.exports = function express() {};\n',
      'apps/api/src/modules/sales/domain/order.ts': [
        "import { Module } from '@nestjs/common';",
        '',
        'export const metadata = Module;',
        '',
      ].join('\n'),
      'apps/api/src/modules/sales/application/charge.ts': [
        "import { NestFactory } from '@nestjs/core';",
        '',
        'export const factory = NestFactory;',
        '',
      ].join('\n'),
      'apps/api/src/kernel/money.ts': [
        "import express from 'express';",
        '',
        'export const server = express;',
        '',
      ].join('\n'),
    },
    expectViolations: [
      { rule: 'no-framework-in-core', from: 'apps/api/src/modules/sales/domain/order.ts' },
      { rule: 'no-framework-in-core', from: 'apps/api/src/modules/sales/application/charge.ts' },
      { rule: 'no-framework-in-core', from: 'apps/api/src/kernel/money.ts' },
    ],
    expectRules: ['no-framework-in-core'],
  },
  {
    name: 'api-core-imports-no-platform',
    intent: 'domain, application and kernel never reach into the platform adapters',
    files: {
      'apps/api/src/modules/sales/domain/order.ts': [
        "import { postgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';",
        '',
        'export const unitOfWork = postgresUnitOfWork;',
        '',
      ].join('\n'),
      'apps/api/src/modules/sales/application/charge.ts': [
        "import { postgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';",
        '',
        'export const charge = (): number => (postgresUnitOfWork ? 1 : 0);',
        '',
      ].join('\n'),
      'apps/api/src/kernel/money.ts': [
        "import { postgresUnitOfWork } from '../platform/database/postgres-unit-of-work';",
        '',
        'export const unitOfWork = postgresUnitOfWork;',
        '',
      ].join('\n'),
      'apps/api/src/platform/database/postgres-unit-of-work.ts': [
        'export const postgresUnitOfWork = 1;',
        '',
      ].join('\n'),
    },
    expectViolations: [
      { rule: 'api-core-imports-no-platform', from: 'apps/api/src/modules/sales/domain/order.ts' },
      {
        rule: 'api-core-imports-no-platform',
        from: 'apps/api/src/modules/sales/application/charge.ts',
      },
      { rule: 'api-core-imports-no-platform', from: 'apps/api/src/kernel/money.ts' },
    ],
    expectRules: ['api-core-imports-no-platform'],
  },
  {
    name: 'api-module-internals-are-private',
    intent: 'another module may only be reached through its index.ts',
    files: {
      'apps/api/src/modules/sales/application/charge.ts': [
        "import { stock } from '../../inventory/domain/stock';",
        '',
        'export const charge = (): number => stock;',
        '',
      ].join('\n'),
      'apps/api/src/modules/inventory/domain/stock.ts': ['export const stock = 1;', ''].join('\n'),
    },
    expectRules: ['api-module-internals-are-private'],
  },
  {
    name: 'legal-layer-direction-stays-clean',
    intent: 'interface -> application -> domain and a cross-module index import are allowed',
    files: {
      'apps/api/src/modules/sales/interface/controller.ts': [
        "import { charge } from '../application/charge';",
        "import { stock } from '../../inventory/index';",
        '',
        'export const handle = (): number => charge() + stock;',
        '',
      ].join('\n'),
      'apps/api/src/modules/sales/application/charge.ts': [
        "import { total } from '../domain/order';",
        '',
        'export const charge = (): number => total();',
        '',
      ].join('\n'),
      'apps/api/src/modules/sales/domain/order.ts': [
        'export const total = (): number => 1;',
        '',
      ].join('\n'),
      'apps/api/src/modules/inventory/index.ts': [
        "export { stock } from './domain/stock';",
        '',
      ].join('\n'),
      'apps/api/src/modules/inventory/domain/stock.ts': ['export const stock = 1;', ''].join('\n'),
    },
    expectClean: true,
  },
  {
    name: 'module-internal-imports-stay-clean',
    intent: 'a module wiring its own layers (and infrastructure -> application) is allowed',
    files: {
      'apps/api/src/modules/sales/sales.module.ts': [
        "import { charge } from './application/charge';",
        "import { save } from './infrastructure/repository';",
        "import { handle } from './interface/controller';",
        '',
        'export const wiring = [charge, save, handle];',
        '',
      ].join('\n'),
      'apps/api/src/modules/sales/interface/controller.ts': [
        "import { charge } from '../application/charge';",
        '',
        'export const handle = (): number => charge();',
        '',
      ].join('\n'),
      'apps/api/src/modules/sales/application/charge.ts': [
        'export const charge = (): number => 1;',
        '',
      ].join('\n'),
      'apps/api/src/modules/sales/infrastructure/repository.ts': [
        "import { charge } from '../application/charge';",
        '',
        'export const save = (): number => charge();',
        '',
      ].join('\n'),
    },
    expectClean: true,
  },
];

async function writeTree(caseDir, files) {
  for (const [relativePath, contents] of Object.entries(files)) {
    const absolutePath = path.join(caseDir, relativePath);
    await mkdir(path.dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, 'utf8');
  }
}

async function cruiseCase(rootDir, testCase) {
  const caseDir = await mkdtemp(path.join(rootDir, 'case-'));
  await writeTree(caseDir, testCase.files);

  // dependency-cruiser turns absolute inputs into paths relative to the
  // process cwd, so the fixture tree must be the cwd for this cruise. That also
  // makes the reported module names match the `^apps/...` rule patterns.
  const previousCwd = process.cwd();
  process.chdir(caseDir);
  try {
    const result = await cruise(['apps'], {
      ...config.options,
      baseDir: caseDir,
      ruleSet: { forbidden: forbiddenRules, allowed: config.allowed ?? [] },
      validate: true,
      outputType: 'json',
    });
    const parsed = JSON.parse(result.output);
    const violations = parsed.summary?.violations ?? [];
    const pairs = new Set();
    for (const violation of violations) {
      pairs.add(`${violation.rule.name} :: ${violation.from}`);
    }
    return pairs;
  } finally {
    process.chdir(previousCwd);
  }
}

function evaluate(testCase, pairs) {
  const problems = [];
  const reportedRules = new Set([...pairs].map((pair) => pair.split(' :: ')[0]));
  const expectedRules = new Set(testCase.expectRules ?? []);

  if (testCase.expectClean) {
    if (pairs.size > 0) {
      problems.push(`expected no violation, got ${[...pairs].join(', ')}`);
    }
    return problems;
  }

  for (const rule of expectedRules) {
    if (!reportedRules.has(rule)) {
      problems.push(`expected rule ${rule} to reject the fixture, it reported nothing`);
    }
  }
  for (const expected of testCase.expectViolations ?? []) {
    const pair = `${expected.rule} :: ${expected.from}`;
    if (!pairs.has(pair)) {
      problems.push(`expected violation ${pair}, not reported`);
    }
  }
  for (const rule of reportedRules) {
    if (!expectedRules.has(rule)) {
      problems.push(`rule ${rule} fired on a fixture it does not own`);
    }
  }
  return problems;
}

function assertRulesAreCovered() {
  const covered = new Set();
  for (const testCase of CASES) {
    for (const rule of testCase.expectRules ?? []) {
      covered.add(rule);
    }
  }
  const uncovered = forbiddenRules.map((rule) => rule.name).filter((name) => !covered.has(name));
  if (uncovered.length > 0) {
    console.error(
      `FAIL uncovered rules (add a fixture so CI keeps proving them): ${uncovered.join(', ')}`,
    );
    process.exitCode = 1;
    return false;
  }
  return true;
}

async function main() {
  if (!assertRulesAreCovered()) {
    return;
  }

  const rootDir = await mkdtemp(path.join(tmpdir(), 'mipyme-os-arch-'));
  const watchdog = setTimeout(() => {
    console.error(`FAIL architecture self-test exceeded ${DEADLINE_MS}ms`);
    process.exit(1);
  }, DEADLINE_MS);

  let failures = 0;
  try {
    for (const testCase of CASES) {
      let problems;
      try {
        problems = evaluate(testCase, await cruiseCase(rootDir, testCase));
      } catch (error) {
        problems = [`cruise failed: ${error instanceof Error ? error.message : String(error)}`];
      }
      if (problems.length === 0) {
        console.log(`ok   ${testCase.name} - ${testCase.intent}`);
      } else {
        failures += 1;
        console.error(`FAIL ${testCase.name} - ${testCase.intent}`);
        for (const problem of problems) {
          console.error(`     ${problem}`);
        }
      }
    }
  } finally {
    clearTimeout(watchdog);
    await rm(rootDir, { recursive: true, force: true });
  }

  const total = CASES.length;
  if (failures > 0) {
    console.error(`\n${total - failures}/${total} architecture fixtures behaved as expected`);
    process.exitCode = 1;
    return;
  }
  console.log(
    `\n${total}/${total} architecture fixtures behaved as expected; ${forbiddenRules.length} rules proven`,
  );
}

await main();
