import { eq, sql } from 'drizzle-orm';
import type { User } from '../domain/user';
import type { NewUser, UserRepository } from '../application/ports/user.repository';
import type { PostgresUnitOfWork } from '../../../platform/database/postgres-unit-of-work';
import { UsernameAlreadyTakenError } from '../domain/identity-errors';
import { identityUser as userTable } from './identity.schema';
import { isUniqueViolation } from './postgres-errors';

/**
 * Drizzle adapter of `UserRepository` (S3, S9).
 *
 * The lookup compares `lower(username)` against the already normalized value:
 * usernames are unique ignoring case, and that index is also what makes the
 * comparison cheap.
 */
const columns = {
  id: userTable.id,
  businessId: userTable.businessId,
  fullName: userTable.fullName,
  username: userTable.username,
  passwordHash: userTable.passwordHash,
  role: userTable.role,
  isActive: userTable.isActive,
};

interface UserRow {
  readonly id: string;
  readonly businessId: string;
  readonly fullName: string;
  readonly username: string;
  readonly passwordHash: string;
  readonly role: User['role'];
  readonly isActive: boolean;
}

function toUser(row: UserRow): User {
  return {
    id: row.id,
    businessId: row.businessId,
    fullName: row.fullName,
    username: row.username,
    passwordHash: row.passwordHash,
    role: row.role,
    isActive: row.isActive,
  };
}

export class PostgresUserRepository implements UserRepository {
  constructor(private readonly unitOfWork: PostgresUnitOfWork) {}

  async create(input: NewUser): Promise<User> {
    try {
      const rows = await this.unitOfWork
        .currentTransaction()
        .insert(userTable)
        .values({
          businessId: input.businessId,
          fullName: input.fullName,
          username: input.username,
          passwordHash: input.passwordHash,
          role: input.role,
          isActive: input.isActive,
        })
        .returning(columns);
      const row = rows[0];
      if (row === undefined) {
        throw new Error('La inserción del usuario no devolvió ninguna fila.');
      }
      return toUser(row);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new UsernameAlreadyTakenError();
      }
      throw error;
    }
  }

  async findByUsername(normalizedUsername: string): Promise<User | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(userTable)
      .where(sql`lower(${userTable.username}) = ${normalizedUsername}`)
      .limit(1);
    const row = rows[0];
    return row === undefined ? undefined : toUser(row);
  }

  async findById(id: string): Promise<User | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(userTable)
      .where(eq(userTable.id, id))
      .limit(1);
    const row = rows[0];
    return row === undefined ? undefined : toUser(row);
  }
}
