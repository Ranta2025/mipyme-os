import { eq, sql } from 'drizzle-orm';
import type { Business } from '../domain/business';
import type { BusinessRepository, NewBusiness } from '../application/ports/business.repository';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { SetupAlreadyCompletedError } from '../domain/identity-errors';
import { business as businessTable } from './identity.schema';
import { isUniqueViolation } from './postgres-errors';

/**
 * Drizzle adapter of `BusinessRepository` (S2, S9).
 *
 * Every statement goes through `currentTransaction()`: the repository never
 * keeps the handle, so it always writes inside the unit of work of the use case.
 *
 * The unique violation of the install constraint is translated here, at the only
 * place that knows about SQLSTATE codes, into the domain error that becomes the
 * 409 of the contracts. That translation is what makes the concurrent setup race
 * a rule of the database instead of a check-then-act in application code.
 */
export class PostgresBusinessRepository implements BusinessRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async count(): Promise<number> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select({ total: sql<number>`count(*)::int` })
      .from(businessTable);
    return rows[0]?.total ?? 0;
  }

  async findById(id: string): Promise<Business | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select({ id: businessTable.id, name: businessTable.name })
      .from(businessTable)
      .where(eq(businessTable.id, id))
      .limit(1);
    const row = rows[0];
    return row === undefined ? undefined : { id: row.id, name: row.name };
  }

  async create(input: NewBusiness): Promise<Business> {
    try {
      const rows = await this.unitOfWork
        .currentTransaction()
        .insert(businessTable)
        .values({ name: input.name })
        .returning({ id: businessTable.id, name: businessTable.name });
      const row = rows[0];
      if (row === undefined) {
        throw new Error('La inserción de la empresa no devolvió ninguna fila.');
      }
      return { id: row.id, name: row.name };
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new SetupAlreadyCompletedError();
      }
      throw error;
    }
  }
}
