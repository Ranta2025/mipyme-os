/**
 * Cross-module surface of the inventory feature (S7).
 *
 * Another feature imports from here and nothing else of this module: the
 * dependency-cruiser rule `api-module-internals-are-private` enforces it. The module is
 * the whole surface: the catalog guard port of S23 is declared by the catalog and
 * **provided** here (the inventory module is global for that one token), so nothing
 * else has to be exported from this file.
 */
export { InventoryModule } from './inventory.module';
