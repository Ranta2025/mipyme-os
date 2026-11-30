import type { UserRole } from '@mipyme-os/contracts';
import type { User } from '../../domain/user';

/**
 * Driven port: users of the business (S2, S3, S9).
 *
 * `findByUsername` takes the already normalized username, so the adapter only
 * has to compare against the case-insensitive unique index.
 */
export const USER_REPOSITORY = Symbol('UserRepository');

export interface NewUser {
  readonly businessId: string;
  readonly fullName: string;
  readonly username: string;
  readonly passwordHash: string;
  readonly role: UserRole;
  readonly isActive: boolean;
}

export interface UserRepository {
  /** @throws UsernameAlreadyTakenError when the username already exists ignoring case. */
  create(input: NewUser): Promise<User>;
  findByUsername(normalizedUsername: string): Promise<User | undefined>;
  findById(id: string): Promise<User | undefined>;
  /**
   * Locks the row of `id` for the rest of the unit and returns it (S13).
   *
   * It is the re-check of the login: the password is verified without a lock so
   * argon2 never serialises different users, and the row is locked afterwards to
   * decide on state that no revoking action can change any more (decision 0007).
   */
  lockById(id: string): Promise<User | undefined>;
}
