import type { SessionUser, UserRole, UserSummary } from '@mipyme-os/contracts';

/**
 * A user of the business. `passwordHash` is the argon2id string and never leaves
 * this layer: the response shapes (`SessionUser`) are built by `toSessionUser`,
 * so no response can carry it by accident (S6).
 */
export interface User {
  readonly id: string;
  readonly businessId: string;
  readonly fullName: string;
  readonly username: string;
  readonly passwordHash: string;
  readonly role: UserRole;
  readonly isActive: boolean;
}

/** The public view of a user: no credential of any kind (S6). */
export function toSessionUser(user: User): SessionUser {
  return {
    id: user.id,
    fullName: user.fullName,
    username: user.username,
    role: user.role,
  };
}

/** One row of the user list (S20): no password, hash or session either (S6). */
export function toUserSummary(user: User): UserSummary {
  return {
    id: user.id,
    fullName: user.fullName,
    username: user.username,
    role: user.role,
    isActive: user.isActive,
  };
}
