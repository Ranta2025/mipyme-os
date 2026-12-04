/**
 * Cross-module surface of the catalog feature (S7).
 *
 * Another feature imports from here and nothing else of this module: the
 * dependency-cruiser rule `api-module-internals-are-private` enforces it. Today a
 * later block (inventory, sales) needs the catalog through its own ports, not
 * through the HTTP controllers, so the only thing exported is the module itself;
 * a public read model for other modules joins this file when a block needs it, and
 * not before.
 */
export { CatalogModule } from './catalog.module';
