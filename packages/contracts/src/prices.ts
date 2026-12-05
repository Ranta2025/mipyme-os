/**
 * Price-list contracts: lists, prices, resolution and their refusals (S15, S16,
 * S35-S39 of the catalog specification).
 *
 * Shape rules that hold for every type here:
 *
 * - **An amount is an exact decimal string, never a `number`** (S6, S36). It
 *   travels as the plain decimal PostgreSQL stores (`numeric(24,8)`), so
 *   `19.99000000` and the `19.99` a form sends are the same amount and the
 *   padded form loses nothing.
 * - **An instant is an ISO 8601 string with timezone**, so a price range has two
 *   unambiguous ends and no shape can carry a local date that means different
 *   things in two machines (S4, S36).
 * - **The business is never part of a body or a response** (S7): it comes from
 *   the session, so a list or a price of another business answers 404.
 * - **Nothing is deleted**: a list is deactivated and reactivated, and a price is
 *   closed with `valid_to`; the history of prices is never rewritten (S35, S37).
 * - **Permissions are not in this file**: reading a list or a price needs
 *   `viewCatalog`, which every role carries, and every write needs `managePrices`,
 *   which is owner only (S39). The matrix lives in `identity.ts`.
 */

import { CATALOG_PATHS } from './catalog.js';

/** Longest name of a price list, in characters, after trimming (S35). */
export const PRICE_LIST_NAME_MAX_LENGTH = 80;

/**
 * Decimal places a price amount may hold. It is the scale of the `numeric(24,8)`
 * column and of `MAX_MONEY_SCALE` in the kernel: an amount with more places
 * cannot be stored, so the contract refuses it before the database does (S36).
 */
export const PRICE_AMOUNT_MAX_SCALE = 8;

/**
 * Integer digits a price amount may hold. `numeric(24,8)` keeps 16 of them; a
 * larger amount would overflow the column, so the contract states the bound the
 * migration uses (S36).
 */
export const PRICE_AMOUNT_MAX_INTEGER_DIGITS = 16;

/** One price list of the business (S15, S35). */
export interface PriceListSummary {
  readonly id: string;
  /** Trimmed, 1 to 80 characters, unique per business ignoring case (S35). */
  readonly name: string;
  /** The list the API uses when a request names none; exactly one per business (S35). */
  readonly isDefault: boolean;
  /** The default list cannot be deactivated; a list is never deleted (S35). */
  readonly isActive: boolean;
}

/** Body of `GET /api/v1/catalog/price-lists`. */
export interface PriceListListResponse {
  readonly priceLists: readonly PriceListSummary[];
}

/** Result of creating, renaming, deactivating or reactivating one list. */
export interface PriceListResponse {
  readonly priceList: PriceListSummary;
}

/** Body of `POST /api/v1/catalog/price-lists` (S35). */
export interface CreatePriceListRequest {
  readonly name: string;
}

/**
 * Body of `PATCH /api/v1/catalog/price-lists/:priceListId` (S35): renaming a list
 * keeps its prices and its default flag.
 */
export interface RenamePriceListRequest {
  readonly name: string;
}

/**
 * One price of one list (S15, S36): the amount of a product or a variant, in one
 * unit and one currency, valid for the half-open range
 * [`validFrom`, `validTo`). `validTo` `null` means the price is still open.
 */
export interface PriceSummary {
  readonly id: string;
  readonly priceListId: string;
  readonly productId: string;
  /** `null` is a product-level price: it applies to every variant (S36). */
  readonly variantId: string | null;
  /** The product's base unit, or a unit with a conversion to it (S36). */
  readonly unitId: string;
  /** One of the kernel currencies (`CUP`, `MLC`, `USD`, …); never converted (S4). */
  readonly currency: string;
  /** Exact decimal string with at most 8 decimal places, never a `number` (S36). */
  readonly amount: string;
  /** Start of the validity range, ISO 8601 with timezone; inclusive. */
  readonly validFrom: string;
  /** End of the range, exclusive; `null` while the price is open. */
  readonly validTo: string | null;
}

/** Body of `GET /api/v1/catalog/prices?priceListId=…`. */
export interface PriceListPricesResponse {
  readonly prices: readonly PriceSummary[];
}

/** Result of setting or ending one price. */
export interface PriceResponse {
  readonly price: PriceSummary;
}

/**
 * Body of `POST /api/v1/catalog/prices` (S36, S37): the price starts at
 * `validFrom`, which cannot be in the past, and setting it closes the open price
 * of the same key at that instant in the same transaction.
 */
export interface CreatePriceRequest {
  readonly priceListId: string;
  readonly productId: string;
  /** `null` is a product-level price; a product without variants cannot name one. */
  readonly variantId: string | null;
  readonly unitId: string;
  readonly currency: string;
  /** Exact decimal string greater than or equal to zero, never a `number`. */
  readonly amount: string;
  /** Instant the price starts; refusals of a past one are in `PRICE_ERROR_CODES`. */
  readonly validFrom: string;
  /** `null` leaves the price open; it must be later than `validFrom`. */
  readonly validTo: string | null;
}

/**
 * Body of `POST /api/v1/catalog/prices/:priceId/end` (S37): a price is never
 * deleted nor updated in place, it is closed at an instant that is not in the
 * past. A price that already started keeps its amount forever.
 */
export interface EndPriceRequest {
  readonly validTo: string;
}

/** Values of `GET /api/v1/catalog/prices/resolve` (S38). */
export interface PriceResolutionQuery {
  readonly productId: string;
  /** The variant the sale names; `null` asks for the product-level price. */
  readonly variantId?: string | null;
  readonly unitId: string;
  readonly currency: string;
  /** Instant of the sale, ISO 8601 with timezone, in `[validFrom, validTo)`. */
  readonly at: string;
  /** Absent means the default list of the business (S35, S38). */
  readonly priceListId?: string | null;
}

/**
 * Result of resolving the price of a sale (S38): the variant price valid at that
 * instant, else the product-level price, else `null`. An inactive list, product
 * or variant resolves to `null` as well.
 */
export interface PriceResolutionResponse {
  readonly price: PriceSummary | null;
}

/**
 * Path of the resolution request, query encoded (S38).
 *
 * The values are query parameters and not a path segment: a product, a variant,
 * a unit, a currency and an instant in a path would be unreadable and easy to
 * splice wrong. The default list is left out when it is absent, so the API picks
 * it.
 */
export function catalogPriceResolvePath(query: PriceResolutionQuery): string {
  const parameters: [string, string][] = [
    ['productId', query.productId],
    ['unitId', query.unitId],
    ['currency', query.currency],
    ['at', query.at],
  ];
  if (query.variantId !== undefined && query.variantId !== null) {
    parameters.splice(1, 0, ['variantId', query.variantId]);
  }
  if (query.priceListId !== undefined && query.priceListId !== null) {
    parameters.push(['priceListId', query.priceListId]);
  }
  // `URLSearchParams` is a browser and Node API; the contract package stays
  // environment-agnostic, so the query is encoded with the standard functions.
  const encoded = parameters
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
    .join('&');
  return `${CATALOG_PATHS.priceResolve}?${encoded}`;
}

/**
 * Envelope code of each price-list failure (S35-S39). The client switches on the
 * code and shows the message next to the field; a code never changes for a given
 * situation.
 */
export const PRICE_ERROR_CODES = {
  /** 409, `CONFLICT`: the list name is taken in the business, ignoring case (S35). */
  duplicatePriceListName: 'CONFLICT',
  /** 409, `CONFLICT`: the default list cannot be deactivated (S35). */
  defaultPriceListCannotBeDeactivated: 'CONFLICT',
  /**
   * 409, `CONFLICT`: an inactive list cannot become the default one (S35). The
   * default list is the one a request that names none uses, so it has to be usable.
   */
  inactivePriceListCannotBeDefault: 'CONFLICT',
  /**
   * 409, `CONFLICT`: the single default flag of the business could not move to the
   * list the request named, so the request is safe to retry (S35).
   */
  defaultPriceListConflict: 'CONFLICT',
  /** 409, `CONFLICT`: another price of the same key overlaps the range (S36). */
  overlappingPrice: 'CONFLICT',
  /** 409, `CONFLICT`: a price that already started keeps its amount forever (S37). */
  pastPriceCannotChange: 'CONFLICT',
  /** 400, `VALIDATION_ERROR`: a new price cannot start in the past (S37). */
  priceStartsInThePast: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: `validTo` is not later than `validFrom` (S36). */
  priceEndBeforeStart: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: `validTo` is earlier than now (S37). */
  priceEndInThePast: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: the unit has no conversion to the product base (S36). */
  priceUnitNotConvertible: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: a product without variants cannot name one (S36). */
  priceVariantNotAllowed: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: a variant price must name the product it belongs to (S36). */
  priceVariantRequired: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: the variant belongs to another product (S36). */
  priceVariantForeign: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: the amount is not an exact decimal >= 0 of the scale (S36). */
  invalidPriceAmount: 'VALIDATION_ERROR',
  /** 400, `VALIDATION_ERROR`: the currency is not one of the kernel set (S36). */
  invalidPriceCurrency: 'VALIDATION_ERROR',
  /** 404, `NOT_FOUND`: no such list in the session's business (S35). */
  unknownPriceList: 'NOT_FOUND',
  /** 404, `NOT_FOUND`: no such price in the session's business (S37). */
  unknownPrice: 'NOT_FOUND',
} as const;

/** Any code `PRICE_ERROR_CODES` maps to. */
export type PriceErrorCode = (typeof PRICE_ERROR_CODES)[keyof typeof PRICE_ERROR_CODES];

/**
 * Spanish messages whose exact wording is part of the contract (S35-S39). Each
 * failure has its own text: two failures sharing one message could not be told
 * apart by a person.
 */
export const PRICE_ERROR_MESSAGES = {
  duplicatePriceListName: 'Ya existe una lista de precios con ese nombre.',
  defaultPriceListCannotBeDeactivated:
    'No puedes desactivar la lista de precios predeterminada: elige otra como predeterminada primero.',
  inactivePriceListCannotBeDefault:
    'No puedes marcar como predeterminada una lista de precios desactivada: actívala primero.',
  defaultPriceListConflict:
    'No se pudo cambiar la lista de precios predeterminada: otra operación la cambió al mismo tiempo. Inténtalo de nuevo.',
  overlappingPrice:
    'Ya hay un precio de esa lista para ese producto, esa unidad y esa moneda en ese período.',
  pastPriceCannotChange:
    'Ese precio ya empezó y su importe no cambia: define un precio nuevo a partir de otra fecha.',
  priceStartsInThePast: 'La fecha de inicio del precio no puede estar en el pasado.',
  priceEndBeforeStart: 'La fecha de fin del precio debe ser posterior a la de inicio.',
  priceEndInThePast: 'La fecha de fin del precio no puede estar en el pasado.',
  priceUnitNotConvertible:
    'La unidad del precio debe ser la unidad base del producto o tener una conversión hacia ella.',
  priceVariantNotAllowed: 'Ese producto no tiene variantes: el precio no puede indicar una.',
  priceVariantRequired: 'Indica el producto al que pertenece la variante del precio.',
  priceVariantForeign: 'La variante no pertenece a ese producto.',
  invalidPriceAmount:
    'El importe del precio debe ser un decimal exacto mayor o igual que cero, con 8 decimales como máximo.',
  invalidPriceCurrency: 'La moneda del precio no es válida.',
  unknownPriceList: 'La lista de precios no existe.',
  unknownPrice: 'El precio no existe.',
} as const;

/**
 * Messages of a rejected price body (HTTP 400, `VALIDATION_ERROR`) that belong to
 * one input. The form shows each one next to its box through
 * `PRICE_VALIDATION_FIELD_BY_MESSAGE`.
 */
export const PRICE_VALIDATION_MESSAGES = {
  priceListNameRequired: 'El nombre de la lista de precios es obligatorio.',
  priceListNameTooLong: 'El nombre de la lista de precios no puede superar los 80 caracteres.',
  priceListNameInvalid: 'El nombre de la lista de precios contiene caracteres no válidos.',
  priceAmountRequired: 'El importe del precio es obligatorio.',
  priceValidFromRequired: 'La fecha de inicio del precio es obligatoria.',
  priceValidFromInvalid: 'La fecha de inicio del precio no es una fecha válida.',
  priceValidToInvalid: 'La fecha de fin del precio no es una fecha válida.',
} as const;

/** Field of a price body a message belongs to. */
export type PriceField =
  | 'name'
  | 'amount'
  | 'currency'
  | 'validFrom'
  | 'validTo'
  | 'priceListId'
  | 'productId'
  | 'variantId'
  | 'unitId';

/**
 * Every price validation message, mapped to the input that produced it. A
 * message missing here has no field to be shown next to.
 */
export const PRICE_VALIDATION_FIELD_BY_MESSAGE: Readonly<Record<string, PriceField>> = {
  [PRICE_VALIDATION_MESSAGES.priceListNameRequired]: 'name',
  [PRICE_VALIDATION_MESSAGES.priceListNameTooLong]: 'name',
  [PRICE_VALIDATION_MESSAGES.priceListNameInvalid]: 'name',
  [PRICE_VALIDATION_MESSAGES.priceAmountRequired]: 'amount',
  [PRICE_VALIDATION_MESSAGES.priceValidFromRequired]: 'validFrom',
  [PRICE_VALIDATION_MESSAGES.priceValidFromInvalid]: 'validFrom',
  [PRICE_VALIDATION_MESSAGES.priceValidToInvalid]: 'validTo',
  // The refusals of S36 that belong to one input travel next to it as well.
  [PRICE_ERROR_MESSAGES.invalidPriceAmount]: 'amount',
  [PRICE_ERROR_MESSAGES.invalidPriceCurrency]: 'currency',
  [PRICE_ERROR_MESSAGES.duplicatePriceListName]: 'name',
  [PRICE_ERROR_MESSAGES.priceVariantNotAllowed]: 'variantId',
  [PRICE_ERROR_MESSAGES.priceVariantRequired]: 'productId',
  [PRICE_ERROR_MESSAGES.priceVariantForeign]: 'variantId',
  [PRICE_ERROR_MESSAGES.priceUnitNotConvertible]: 'unitId',
  [PRICE_ERROR_MESSAGES.priceStartsInThePast]: 'validFrom',
  [PRICE_ERROR_MESSAGES.priceEndInThePast]: 'validTo',
  [PRICE_ERROR_MESSAGES.priceEndBeforeStart]: 'validTo',
};
