import { describe, expect, it } from 'vitest';
import { createApplication } from '../../bootstrap';
import { testConfig } from '../testing/app-harness.test-support';
import { UnitOfWork } from '../../kernel/unit-of-work';
import { PostgresConnection } from './postgres-connection';
import { PostgresUnitOfWork } from './postgres-unit-of-work';

/**
 * Wiring proof: the platform module binds the kernel port to the PostgreSQL
 * adapter, so a business module can inject `UnitOfWork` and nothing else. Boots
 * the real application wiring without listening and without a database: the pool
 * connects lazily, so no test here needs PostgreSQL.
 */
describe('DatabaseModule wiring', () => {
  it('provides the UnitOfWork port through the platform module', async () => {
    const handle = await createApplication(
      testConfig({ databaseUrl: 'postgres://mipyme:clave@127.0.0.1:1/mipyme' }),
    );

    try {
      expect(handle.app.get(UnitOfWork)).toBeInstanceOf(PostgresUnitOfWork);
      expect(handle.app.get(PostgresConnection)).toBeInstanceOf(PostgresConnection);
    } finally {
      await handle.app.close();
    }
  });
});
