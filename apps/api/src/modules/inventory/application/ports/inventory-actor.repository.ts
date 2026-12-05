import type { UserRole } from '@mipyme-os/contracts';

/**
 * Driven port: the signed-in user as the inventory block sees it (S24, S23,
 * decision 0007).
 *
 * The role and the active state are read from `identity_user` **inside** the unit of
 * work of the change, never from the session, so a user demoted or deactivated a
 * moment ago cannot complete an action the role no longer carries. The inventory
 * module reaches the row through this port instead of importing another module's
 * internals, and it reads only the four columns below.
 *
 * `lockInBusiness` takes the row for the rest of the unit on a write path: the
 * permission check and the change it authorises are then one step, and it is the
 * **first** lock of every inventory write (the fixed order of S20 is actor, counter,
 * balances).
 */
export const INVENTORY_ACTOR_REPOSITORY = Symbol('InventoryActorRepository');

export interface InventoryActor {
  readonly id: string;
  readonly businessId: string;
  readonly role: UserRole;
  readonly isActive: boolean;
}

export interface InventoryActorRepository {
  /** The actor of a read: no lock, the transaction's own snapshot. */
  findInBusiness(userId: string, businessId: string): Promise<InventoryActor | undefined>;
  /** The actor of a write: the row is locked for the rest of the unit. */
  lockInBusiness(userId: string, businessId: string): Promise<InventoryActor | undefined>;
}
