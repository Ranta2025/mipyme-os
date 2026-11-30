import { eq, inArray, and, asc, sql } from 'drizzle-orm';
import type { User } from '../domain/user';
import type { NewUser, UserRepository } from '../application/ports/user.repository';
import type {
  UserActiveChange,
  UserManagementRepository,
  UserNameAndRoleChange,
  UserPasswordHashChange,
  UserListQuery,
} from '../application/ports/user-management.repository';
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

export class PostgresUserRepository implements UserRepository, UserManagementRepository {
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

  async lockById(id: string): Promise<User | undefined> {
    // Same statement as `lockByIds`, so the lock order and the row shape stay one
    // implementation (S13, S19).
    const [row] = await this.lockByIds([id]);
    return row;
  }

  async createUser(input: NewUser): Promise<User> {
    // The rule and its unique-index mapping live in `create` (S21): this port
    // exposes the same operation to the management use case, not a copy of it.
    return await this.create(input);
  }

  async list(query: UserListQuery): Promise<readonly User[]> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(userTable)
      .where(eq(userTable.businessId, query.businessId))
      .orderBy(asc(userTable.fullName), asc(userTable.username));
    return rows.map(toUser);
  }

  async findInBusiness(id: string, businessId: string): Promise<User | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(userTable)
      .where(and(eq(userTable.id, id), eq(userTable.businessId, businessId)))
      .limit(1);
    const row = rows[0];
    return row === undefined ? undefined : toUser(row);
  }

  async lockByIds(ids: readonly string[]): Promise<readonly User[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) {
      return [];
    }
    const rows = await this.unitOfWork
      .currentTransaction()
      .select(columns)
      .from(userTable)
      .where(inArray(userTable.id, unique))
      // Locked in id order: two managers of each other take the same order and
      // cannot deadlock (S19).
      .orderBy(asc(userTable.id))
      .for('update');
    return rows.map(toUser);
  }

  async updateNameAndRole(input: UserNameAndRoleChange): Promise<User | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .update(userTable)
      .set({ fullName: input.fullName, role: input.role })
      .where(and(eq(userTable.id, input.id), eq(userTable.businessId, input.businessId)))
      .returning(columns);
    const row = rows[0];
    return row === undefined ? undefined : toUser(row);
  }

  async setActive(input: UserActiveChange): Promise<User | undefined> {
    const rows = await this.unitOfWork
      .currentTransaction()
      .update(userTable)
      .set({ isActive: input.isActive })
      .where(and(eq(userTable.id, input.id), eq(userTable.businessId, input.businessId)))
      .returning(columns);
    const row = rows[0];
    return row === undefined ? undefined : toUser(row);
  }

  async setPasswordHash(input: UserPasswordHashChange): Promise<void> {
    await this.unitOfWork
      .currentTransaction()
      .update(userTable)
      .set({ passwordHash: input.passwordHash })
      .where(and(eq(userTable.id, input.id), eq(userTable.businessId, input.businessId)));
  }
}
