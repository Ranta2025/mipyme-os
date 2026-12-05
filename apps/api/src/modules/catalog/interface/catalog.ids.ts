import { normalizeCatalogUuid } from '../domain/catalog-id';
import {
  unknownBarcode,
  unknownCategory,
  unknownConversion,
  unknownPrice,
  unknownPriceList,
  unknownProduct,
  unknownUnit,
  unknownVariant,
} from './catalog-http-errors';

/**
 * The ids of the catalog paths (S8-S11).
 *
 * Each id is a `uuid` column, so a malformed value is not a row that exists: it
 * answers the same `404` as an id of another business, before any query. Without
 * this, the database would reject the cast with a `500` and the client would see
 * an internal error instead of "la categoría no existe".
 */
export function categoryIdOf(value: string): string {
  const id = normalizeCatalogUuid(value);
  if (id === undefined) {
    throw unknownCategory();
  }
  return id;
}

export function unitIdOf(value: string): string {
  const id = normalizeCatalogUuid(value);
  if (id === undefined) {
    throw unknownUnit();
  }
  return id;
}

export function productIdOf(value: string): string {
  const id = normalizeCatalogUuid(value);
  if (id === undefined) {
    throw unknownProduct();
  }
  return id;
}

export function barcodeIdOf(value: string): string {
  const id = normalizeCatalogUuid(value);
  if (id === undefined) {
    throw unknownBarcode();
  }
  return id;
}

export function conversionIdOf(value: string): string {
  const id = normalizeCatalogUuid(value);
  if (id === undefined) {
    throw unknownConversion();
  }
  return id;
}

/** The id of a price list (S35): a malformed one is not a list of the business. */
export function priceListIdOf(value: string): string {
  const id = normalizeCatalogUuid(value);
  if (id === undefined) {
    throw unknownPriceList();
  }
  return id;
}

/** The id of one price of the history (S37). */
export function priceIdOf(value: string): string {
  const id = normalizeCatalogUuid(value);
  if (id === undefined) {
    throw unknownPrice();
  }
  return id;
}

export function variantIdOf(value: string): string {
  const id = normalizeCatalogUuid(value);
  if (id === undefined) {
    throw unknownVariant();
  }
  return id;
}
