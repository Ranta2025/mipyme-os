import type { InventoryActor, InventoryActorRepository } from './ports/inventory-actor.repository';
import type { InventoryPermission } from '../domain/inventory-permissions';
import { inventoryCan } from '../domain/inventory-permissions';
import { InventoryForbiddenError, InventoryUnauthenticatedError } from '../domain/inventory-errors';

/**
 * The actor of an inventory request (S24).
 *
 * The session names who is asking; what the person **may** do is read from
 * `identity_user` inside the unit of work, so the permission and the change it
 * authorises are one step: a user demoted or deactivated a moment ago cannot complete
 * an action the role no longer carries (decision 0007).
 *
 * A missing, foreign, inactive or replaced user is answered as `401`, the same way the
 * identity guard answers a session of a user that is gone: the session cookie is not a
 * reason to keep acting. A role without the capability is a `403`. Both failures
 * abandon the unit, so nothing is written.
 *
 * The application layer takes a minimal session shape (`userId` and `businessId`)
 * instead of importing the identity module, so the inventory core depends on nothing
 * outward.
 */
export interface InventorySession {
  readonly userId: string;
  readonly businessId: string;
}

async function actorOf(
  actors: InventoryActorRepository,
  session: InventorySession,
  permission: InventoryPermission,
  lock: boolean,
): Promise<InventoryActor> {
  const actor = lock
    ? await actors.lockInBusiness(session.userId, session.businessId)
    : await actors.findInBusiness(session.userId, session.businessId);
  if (
    actor === undefined ||
    !actor.isActive ||
    actor.id !== session.userId ||
    actor.businessId !== session.businessId
  ) {
    throw new InventoryUnauthenticatedError();
  }
  if (!inventoryCan(actor.role, permission)) {
    throw new InventoryForbiddenError();
  }
  return actor;
}

/** The actor of a read: role and active state as this transaction sees them. */
export async function requireInventoryViewer(
  actors: InventoryActorRepository,
  session: InventorySession,
): Promise<InventoryActor> {
  return await actorOf(actors, session, 'viewInventory', false);
}

/**
 * The actor of a write: the row is locked for the rest of the unit, so the permission
 * check and the change cannot be split by a concurrent demotion. It is the first lock
 * of every inventory write (S20).
 */
export async function requireInventoryManager(
  actors: InventoryActorRepository,
  session: InventorySession,
): Promise<InventoryActor> {
  return await actorOf(actors, session, 'manageInventory', true);
}

/**
 * The actor of a settings change (S23): `manageInventorySettings`, which only the
 * owner carries. An `admin` that may post a document answers the `403` of the
 * contract here.
 */
export async function requireInventorySettingsManager(
  actors: InventoryActorRepository,
  session: InventorySession,
): Promise<InventoryActor> {
  return await actorOf(actors, session, 'manageInventorySettings', true);
}
