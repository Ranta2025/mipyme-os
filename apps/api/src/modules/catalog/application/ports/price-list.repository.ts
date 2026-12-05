import type { PriceList } from '../../domain/price-list';

/**
 * Driven port: the price lists of the session's business (S15, S35).
 *
 * Every read is scoped by `businessId` from the session (S7). A list is never
 * deleted: it is deactivated and reactivated, and the name stays taken after the
 * deactivation too, because the unique index of the business compares `lower(name)`.
 *
 * Three rules are decided by the database, so two parallel requests leave exactly
 * one winner:
 *
 * - `catalog_price_list_business_name_lower_unique`: one name per business,
 *   ignoring case. `create` and `rename` translate its `23505` into
 *   `DuplicatePriceListNameError` (the `409` of the contract).
 * - `catalog_price_list_single_default_unique`: one default per business, as a
 *   partial unique index. `makeDefault` **clears the stored default first** and
 *   then sets the flag on the target, as two statements of one unit: the index is
 *   not deferrable and is checked row by row, so one statement that rewrites both
 *   rows can leave two defaults in the middle and the server refuses it.
 *   `makeDefault` translates that `23505` into `PriceListDefaultConflictError`
 *   (the retryable `409` of the contract) instead of letting it become a `500`.
 * - `catalog_price_list_default_active_check`: the default is a list that can be
 *   used. The use case refuses the state first; the check keeps a writer that
 *   skipped it from storing it.
 *
 * Lock order of the list writes (S35, S6): the actor row — held by
 * `requireCatalogPriceManager` for the rest of the unit —, then, only on the
 * creation path, `lockCreateScope` (a transaction-scoped advisory lock of the
 * business), then the list rows in `id` ascending order (`lockAllInBusiness`,
 * `lockInBusiness`). The advisory lock exists because the **first** list decides
 * the default flag and, on an empty business, there is no row to lock: without it
 * two parallel creations would both see no list and both try to be the default.
 */
export const PRICE_LIST_REPOSITORY = Symbol('PriceListRepository');

/** One list to create, already trimmed and accepted by the domain (S35). */
export interface NewPriceList {
  readonly businessId: string;
  /** Trimmed, 1 to 80 characters; unique per business ignoring case. */
  readonly name: string;
  /** `true` only for the first list of a business (S35). */
  readonly isDefault: boolean;
}

export interface PriceListEdit {
  readonly id: string;
  readonly businessId: string;
  readonly name: string;
}

export interface PriceListActiveChange {
  readonly id: string;
  readonly businessId: string;
  readonly isActive: boolean;
}

export interface PriceListDefaultChange {
  readonly id: string;
  readonly businessId: string;
}

export interface PriceListRepository {
  /** The lists of the business, ordered by name ignoring case (S35). */
  list(businessId: string): Promise<readonly PriceList[]>;
  findInBusiness(id: string, businessId: string): Promise<PriceList | undefined>;
  /** The list a request that names none uses; `undefined` before the first one. */
  findDefault(businessId: string): Promise<PriceList | undefined>;
  /**
   * Serialises the creation of the first list of a business: a transaction-scoped
   * advisory lock keyed on the business, released when the unit ends (S35).
   */
  lockCreateScope(businessId: string): Promise<void>;
  /**
   * Locks **every** list row of the business in `id` ascending order (S35, S6) and
   * returns them.
   *
   * That is what makes two parallel `make-default` requests, or two parallel
   * creations once a list exists, wait for each other in one order: the second one
   * then reads the flags the first one committed.
   */
  lockAllInBusiness(businessId: string): Promise<readonly PriceList[]>;
  /** The row lock of a rename or a state action, so two of them serialise on it. */
  lockInBusiness(id: string, businessId: string): Promise<PriceList | undefined>;
  /** @throws DuplicatePriceListNameError when the business already has that name. */
  create(input: NewPriceList): Promise<PriceList>;
  /** @throws DuplicatePriceListNameError when another list holds that name. */
  rename(input: PriceListEdit): Promise<PriceList | undefined>;
  setActive(input: PriceListActiveChange): Promise<PriceList | undefined>;
  /**
   * Clears the stored default flag of the business and sets it on this list, as two
   * statements of one unit in that order (S35), so the partial unique index never
   * holds two defaults.
   *
   * @throws PriceListDefaultConflictError when the index refused the move anyway.
   */
  makeDefault(input: PriceListDefaultChange): Promise<PriceList | undefined>;
}
