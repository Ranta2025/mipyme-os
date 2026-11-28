import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// Vitest runs the API tests through SWC so NestJS decorators keep their
// `emitDecoratorMetadata` output (needed once DI and HTTP e2e tests arrive).
export default defineConfig({
  plugins: [swc.vite()],
  test: {
    environment: 'node',
    include: ['src/**/*.spec.ts'],
    // Integration suites need a real PostgreSQL; `npm run test:integration`
    // runs them with vitest.integration.config.mts.
    exclude: ['**/node_modules/**', 'src/**/*.int.spec.ts'],
    maxWorkers: 2,
  },
});
