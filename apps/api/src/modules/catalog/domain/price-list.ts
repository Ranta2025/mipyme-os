import { PRICE_LIST_NAME_MAX_LENGTH, PRICE_VALIDATION_MESSAGES } from '@mipyme-os/contracts';
import { assertCatalogText } from './catalog-values';
import {
  DefaultPriceListDeactivationError,
  InactivePriceListCannotBeDefaultError,
} from './price-errors';

/**
 * The price lists of the business (S15, S35).
 *
 * A list is a name, a default flag and an active state; it is never deleted. Two
 * rules are about the row and not the body, so they live here and not in the
 * controller:
 *
 * 1. **the name is trimmed and bounded like the rest of the catalog**, because
 *    the unique index of the business compares `lower(name)`: `" Minorista"` and
 *    `"Minorista"` are the same list, and a control character cannot be stored at
 *    all (the same normalization of `catalog-values.ts`).
 * 2. **the default list cannot be deactivated** (S35): the API would be left
 *    without the list it uses when a request names none, and the partial unique
 *    index only covers the active default. The reply is a 409, so the client
 *    moves the flag first.
 */

/** One price list of the business (S15, S35). */
export interface PriceList {
  readonly id: string;
  readonly businessId: string;
  /** Trimmed; unique per business ignoring case. */
  readonly name: string;
  /** The list used when a request names none; exactly one per business (S35). */
  readonly isDefault: boolean;
  readonly isActive: boolean;
}

/**
 * The name of a price list: trimmed, 1 to 80 characters, no control characters
 * (S35). Returns the value the column stores.
 */
export function assertPriceListName(value: unknown): string {
  return assertCatalogText(value, {
    maxLength: PRICE_LIST_NAME_MAX_LENGTH,
    required: PRICE_VALIDATION_MESSAGES.priceListNameRequired,
    tooLong: PRICE_VALIDATION_MESSAGES.priceListNameTooLong,
    invalid: PRICE_VALIDATION_MESSAGES.priceListNameInvalid,
    field: 'name',
  });
}

/**
 * Refuses deactivating the default list (S35).
 *
 * @throws DefaultPriceListDeactivationError when the list is the default one,
 * active or not: the flag has to move to another list first.
 */
export function assertPriceListDeactivatable(list: {
  readonly isDefault: boolean;
  readonly isActive: boolean;
}): void {
  if (list.isDefault) {
    throw new DefaultPriceListDeactivationError();
  }
}

/**
 * Refuses making an inactive list the default one (S35).
 *
 * The default list is the one a request that names none uses, so it has to be a
 * list a sale can price from; the table also refuses the state with
 * `catalog_price_list_default_active_check`, which is what makes the rule hold for
 * a writer that skips this function.
 *
 * @throws InactivePriceListCannotBeDefaultError when the list is deactivated.
 */
export function assertPriceListDefaultable(list: { readonly isActive: boolean }): void {
  if (!list.isActive) {
    throw new InactivePriceListCannotBeDefaultError();
  }
}
