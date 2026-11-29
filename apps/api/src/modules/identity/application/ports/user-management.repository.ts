import type { UserRole } from '@mipyme-os/contracts';
import type { User } from '../../domain/user';
import type { NewUser } from './user.repository';

/**
 * Driven port: the reads and writes of user management (S10, S11, S19-S21).
 *
 * It is separate from `UserRepository` so the login and session paths keep the
 * small port they need; this one exists for the management screen and for the
 * locks that make a check and its change one atomic step.
 */
export const USER_MANAGEMENT_REPOSITORY = Symbol('UserManagementRepository');

export interface UserListQuery {
  /** Users of this business only: the session's business (S12). */
  readonly businessId: string;
}

export interface UserNameAndRoleChange {
  readonly id: string;
  readonly businessId: string;
  readonly fullName: string;
  readonly role: UserRole;
}

export interface UserActiveChange {
  readonly id: string;
  readonly businessId: string;
  readonly isActive: boolean;
}

export interface UserPasswordHashChange {
  readonly id: string;
  readonly businessId: string;
  readonly passwordHash: string;
}

export interface UserManagementRepository {
  /**
   * Creates a user with the same rules as `UserRepository.create`: the unique
   * index ignores case and the adapter maps it to `UsernameAlreadyTakenError`
   * (S21), so concurrent creation has one winner.
   */
  createUser(input: NewUser): Promise<User>;
  /** Every user of the business, ordered by full name (S20). */
  list(query: UserListQuery): Promise<readonly User[]>;
  findInBusiness(id: string, businessId: string): Promise<User | undefined>;
  /**
   * Locks the rows of `ids` for the rest of the unit, in ascending id order, and
   * returns them. Rows that do not exist are simply absent; the caller checks the
   * business, so a target outside the session's business is a 404 and never a
   * cross-business write. Locking in id order is what keeps two managers of each
   * other from deadlocking (S19).
   */
  lockByIds(ids: readonly string[]): Promise<readonly User[]>;
  /** @returns the updated row, or undefined when it is not in the business. */
  updateNameAndRole(input: UserNameAndRoleChange): Promise<User | undefined>;
  /** @returns the updated row, or undefined when it is not in the business. */
  setActive(input: UserActiveChange): Promise<User | undefined>;
  setPasswordHash(input: UserPasswordHashChange): Promise<void>;
}
