/**
 * Cross-module surface of the inventory feature (S7).
 *
 * Another feature imports from here and nothing else of this module: the
 * dependency-cruiser rule `api-module-internals-are-private` enforces it. So far no
 * block needs inventory data (the catalog guard port of S23 arrives with T18 and will
 * be exported from here), so the module itself is the whole surface.
 */
export { InventoryModule } from './inventory.module';
