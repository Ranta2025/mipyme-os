import { IDENTITY_ROLE_PERMISSIONS, type UserRole } from '@mipyme-os/contracts';

/**
 * The capabilities of the inventory block (S24, decision 0007).
 *
 * The matrix itself lives in `packages/contracts`, so the guard, the use cases and
 * the panel read the same values; this file only names them and answers the
 * question for one role. `viewInventory` is for every role — a cashier looks the
 * stock up to sell it — `manageInventory` for the owner, the admin and the
 * warehouse role, and `manageInventorySettings` for the owner alone, because the
 * negative-stock setting changes what the business accepts (S23).
 */
export type InventoryPermission = 'viewInventory' | 'manageInventory' | 'manageInventorySettings';

/** Whether the role carries the inventory capability. */
export function inventoryCan(role: UserRole, permission: InventoryPermission): boolean {
  return IDENTITY_ROLE_PERMISSIONS[role][permission];
}
