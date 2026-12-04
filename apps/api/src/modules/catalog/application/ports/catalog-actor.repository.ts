import type { UserRole } from '@mipyme-os/contracts';

/**
 * Driven port: the signed-in user as the catalog sees it (S12, decision 0007).
 *
 * The role and the active state are read from `identity_user` **inside** the unit
 * of work of the change, never from the session, so a user demoted or deactivated
 * a moment ago cannot complete an action the role no longer carries. That is the
 * same rule the identity vertical follows; the catalog reaches the row through
 * this port instead of importing another module's internals, and it reads only
 * the four columns below.
 *
 * `lockInBusiness` takes the row for the rest of the unit on a write path: the
 * permission check and the change it authorises are then one step. A catalog path
 * takes this single row and no other row of `identity_user`, and the identity
 * paths never take a catalog row, so the two lock orders cannot close a cycle.
 */
export const CATALOG_ACTOR_REPOSITORY = Symbol('CatalogActorRepository');

export interface CatalogActor {
  readonly id: string;
  readonly businessId: string;
  readonly role: UserRole;
  readonly isActive: boolean;
}

export interface CatalogActorRepository {
  /** The actor of a read: no lock, the transaction's own snapshot. */
  findInBusiness(userId: string, businessId: string): Promise<CatalogActor | undefined>;
  /** The actor of a write: the row is locked for the rest of the unit. */
  lockInBusiness(userId: string, businessId: string): Promise<CatalogActor | undefined>;
}
