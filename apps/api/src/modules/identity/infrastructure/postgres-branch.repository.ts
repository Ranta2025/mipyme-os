import { and, asc, desc, eq } from 'drizzle-orm';
import type { Branch } from '../domain/branch';
import type {
  BranchActiveChange,
  BranchEdit,
  BranchRepository,
  NewBranch,
} from '../application/ports/branch.repository';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { BranchNameAlreadyTakenError } from '../domain/identity-errors';
import { branch as branchTable } from './identity.schema';
import { isUniqueViolation } from './postgres-errors';

/**
 * Drizzle adapter of `BranchRepository` (S35, S37, S9).
 *
 * Every statement goes through `currentTransaction()`, so a repository call is
 * part of the use case's unit and never writes on its own.
 *
 * The two unique indexes of the table are what decide the rules: a duplicate name
 * ignoring case comes back as `23505` and is translated here — the only place
 * that knows SQLSTATE codes — into `BranchNameAlreadyTakenError`, and a second
 * main branch cannot even be inserted. The partial index on the name is also why
 * two parallel creations have exactly one winner.
 */
const columns = {
  id: branchTable.id,
  businessId: branchTable.businessId,
  name: branchTable.name,
  address: branchTable.address,
  phone: branchTable.phone,
  isActive: branchTable.isActive,
  isMain: branchTable.isMain,
};

interface BranchRow {
  readonly id: string;
  readonly businessId: string;
  readonly name: string;
  readonly address: string | null;
  readonly phone: string | null;
  readonly isActive: boolean;
  readonly isMain: boolean;
}

function toBranch(row: BranchRow): Branch {
  return {
    id: row.id,
    businessId: row.businessId,
    name: row.name,
    address: row.address,
    phone: row.phone,
    isActive: row.isActive,
    isMain: row.isMain,
  };
}

export class PostgresBranchRepository implements BranchRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async list(businessId: string): Promise<readonly Branch[]> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(branchTable)
      .where(eq(branchTable.businessId, businessId))
      // The main branch first (S39 marks it), then by name: one stable order.
      .orderBy(desc(branchTable.isMain), asc(branchTable.name), asc(branchTable.id));
    return rows.map(toBranch);
  }

  async create(input: NewBranch): Promise<Branch> {
    try {
      const rows = await this.unitOfWork
        .currentTransaction()
        .insert(branchTable)
        .values({
          businessId: input.businessId,
          name: input.name,
          address: input.address,
          phone: input.phone,
          isMain: input.isMain,
        })
        .returning(columns);
      const row = rows[0];
      if (row === undefined) {
        throw new Error('La inserción de la sucursal no devolvió ninguna fila.');
      }
      return toBranch(row);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new BranchNameAlreadyTakenError();
      }
      throw error;
    }
  }

  async findInBusiness(id: string, businessId: string): Promise<Branch | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(branchTable)
      .where(and(eq(branchTable.id, id), eq(branchTable.businessId, businessId)))
      .limit(1);
    const row = rows[0];
    return row === undefined ? undefined : toBranch(row);
  }

  async lockInBusiness(id: string, businessId: string): Promise<Branch | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(branchTable)
      .where(and(eq(branchTable.id, id), eq(branchTable.businessId, businessId)))
      // The row lock of the edit and the state actions (S37): one row, so two
      // managers of the same branch wait instead of closing a cycle.
      .for('update');
    const row = rows[0];
    return row === undefined ? undefined : toBranch(row);
  }

  async update(input: BranchEdit): Promise<Branch | undefined> {
    try {
      const rows = await this.unitOfWork
        .currentTransaction()
        .update(branchTable)
        .set({ name: input.name, address: input.address, phone: input.phone })
        .where(and(eq(branchTable.id, input.id), eq(branchTable.businessId, input.businessId)))
        .returning(columns);
      const row = rows[0];
      return row === undefined ? undefined : toBranch(row);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new BranchNameAlreadyTakenError();
      }
      throw error;
    }
  }

  async setActive(input: BranchActiveChange): Promise<Branch | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .update(branchTable)
      .set({ isActive: input.isActive })
      .where(and(eq(branchTable.id, input.id), eq(branchTable.businessId, input.businessId)))
      .returning(columns);
    const row = rows[0];
    return row === undefined ? undefined : toBranch(row);
  }
}
