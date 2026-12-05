import { IDENTITY_ROLE_PERMISSIONS, type UserRole } from '@mipyme-os/contracts';

/**
 * The capabilities of the catalog (S12, S39, decision 0007).
 *
 * The matrix itself lives in `packages/contracts`, so the guard, the use cases
 * and the panel read the same values; this file only names them and answers the
 * question for one role. `viewCatalog` is for every role — a cashier looks a
 * product and a barcode up to sell it — `manageCatalog` for the owner and the
 * admin, and `managePrices` for the owner alone (S39 of block C3).
 */
export type CatalogPermission = 'viewCatalog' | 'manageCatalog' | 'managePrices';

/** Whether the role carries the catalog capability. */
export function catalogCan(role: UserRole, permission: CatalogPermission): boolean {
  return IDENTITY_ROLE_PERMISSIONS[role][permission];
}
