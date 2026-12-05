import type { CatalogActor, CatalogActorRepository } from './ports/catalog-actor.repository';
import type { CatalogPermission } from '../domain/catalog-permissions';
import { catalogCan } from '../domain/catalog-permissions';
import { CatalogForbiddenError, CatalogUnauthenticatedError } from '../domain/catalog-errors';

/**
 * The actor of a catalog request (S12).
 *
 * The session names who is asking; what the person **may** do is read from
 * `identity_user` inside the unit of work, so the permission and the change it
 * authorises are one step: a user demoted or deactivated a moment ago cannot
 * complete an action the role no longer carries (decision 0007).
 *
 * A missing, foreign, inactive or replaced user is answered as `401`, the same
 * way the identity guard answers a session of a user that is gone: the session
 * cookie is not a reason to keep acting. A role without the capability is a
 * `403`. Both failures abandon the unit, so nothing is written.
 *
 * The application layer takes a minimal session shape (`userId` and
 * `businessId`) instead of importing the identity module, so the catalog core
 * depends on nothing outward.
 */
export interface CatalogSession {
  readonly userId: string;
  readonly businessId: string;
}

async function actorOf(
  actors: CatalogActorRepository,
  session: CatalogSession,
  permission: CatalogPermission,
  lock: boolean,
): Promise<CatalogActor> {
  const actor = lock
    ? await actors.lockInBusiness(session.userId, session.businessId)
    : await actors.findInBusiness(session.userId, session.businessId);
  if (
    actor === undefined ||
    !actor.isActive ||
    actor.id !== session.userId ||
    actor.businessId !== session.businessId
  ) {
    throw new CatalogUnauthenticatedError();
  }
  if (!catalogCan(actor.role, permission)) {
    throw new CatalogForbiddenError();
  }
  return actor;
}

/** The actor of a read: role and active state as this transaction sees them. */
export async function requireCatalogViewer(
  actors: CatalogActorRepository,
  session: CatalogSession,
): Promise<CatalogActor> {
  return await actorOf(actors, session, 'viewCatalog', false);
}

/**
 * The actor of a write: the row is locked for the rest of the unit, so the
 * permission check and the change cannot be split by a concurrent demotion.
 */
export async function requireCatalogManager(
  actors: CatalogActorRepository,
  session: CatalogSession,
): Promise<CatalogActor> {
  return await actorOf(actors, session, 'manageCatalog', true);
}

/**
 * The actor of a price write (S16, S39): the row is locked for the rest of the
 * unit and the role has to carry `managePrices`.
 *
 * It is the same check as `requireCatalogManager` with another capability: the
 * owner alone edits prices, so an `admin` that may create the product answers the
 * `403` of the contract here (S39).
 */
export async function requireCatalogPriceManager(
  actors: CatalogActorRepository,
  session: CatalogSession,
): Promise<CatalogActor> {
  return await actorOf(actors, session, 'managePrices', true);
}
