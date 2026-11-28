import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

/**
 * Integration suite: locks, rollback and isolation are proven against a real
 * PostgreSQL (`INTEGRATION_DATABASE_URL`, see the README). Kept apart from the
 * unit run so `npm test` never needs a database.
 *
 * Sequential on purpose: two concurrent suites would fight for the same rows and
 * a 6 GB machine has no room for more workers.
 */
export default defineConfig({
  plugins: [swc.vite()],
  test: {
    environment: 'node',
    include: ['src/**/*.int.spec.ts'],
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
