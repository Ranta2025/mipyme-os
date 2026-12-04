import { IDENTITY_ROLE_PERMISSIONS, type UserRole } from '@mipyme-os/contracts';

/**
 * The two capabilities of the catalog (S12, decision 0007).
 *
 * The matrix itself lives in `packages/contracts`, so the guard, the use cases
 * and the panel read the same values; this file only names the pair and answers
 * the question for one role. `viewCatalog` is for every role — a cashier looks a
 * product and a barcode up to sell it — and `manageCatalog` for the owner and the
 * admin.
 */
export type CatalogPermission = 'viewCatalog' | 'manageCatalog';

/** Whether the role carries the catalog capability. */
export function catalogCan(role: UserRole, permission: CatalogPermission): boolean {
  return IDENTITY_ROLE_PERMISSIONS[role][permission];
}
