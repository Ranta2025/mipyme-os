import {
  MAX_MONEY_SCALE,
  Money,
  MoneyError,
  isSupportedCurrency,
  type CurrencyCode,
  type MoneyAmountInput,
} from '../../../kernel/money';
import {
  CATALOG_ERROR_MESSAGES,
  PRICE_AMOUNT_MAX_INTEGER_DIGITS,
  PRICE_VALIDATION_MESSAGES,
} from '@mipyme-os/contracts';
import { CatalogValidationError } from './catalog-errors';
import {
  InvalidPriceAmountError,
  InvalidPriceCurrencyError,
  PastPriceCannotChangeError,
  PriceEndBeforeStartError,
  PriceEndInThePastError,
  PriceStartsInThePastError,
  PriceUnitNotConvertibleError,
  PriceVariantForeignError,
  PriceVariantNotAllowedError,
  PriceVariantRequiredError,
} from './price-errors';

/**
 * The rules of one price (S4, S36, S37), plain TypeScript.
 *
 * A price is an exact amount of one currency, for one (list, product, variant,
 * unit) key, valid on the half-open range [`validFrom`, `validTo`). The four
 * rules a request can break are decided here so the use case, the resolutions and
 * the tests read the same code:
 *
 * 1. **the amount is exact** and never a `number` (S6): it is parsed by the
 *    kernel `Money`, refused when negative and refused when it needs more
 *    decimal places or integer digits than `numeric(24,8)` holds (S36).
 * 2. **the currency is one of the kernel set** (S36); nothing is converted (S4).
 * 3. **the range cannot start in the past** and cannot end before it starts or in
 *    the past (S37). Setting a new price closes the open one of the same key at
 *    the new start (`closeOpenPriceAt`), which is the only way a price changes.
 * 4. **repeating the current open amount is a no-op** (S37), compared as exact
 *    decimals: the padded `10.00000000` of the column equals a request of `10`.
 *    Only a real repeat counts — no end and a start that says "from now" (or
 *    repeats the stored one); a bounded end or a start that moves the price is a
 *    new price (`isRepeatOfOpenPrice`).
 *
 * The unit and the variant of the key are checked by `assertPriceTarget` and
 * `assertPriceUnitConvertible`, with the facts the use case read under its locks.
 */

/**
 * One closed or open validity range. `validTo` `null` means the price is still
 * open; the range is half-open, so the start belongs to it and the end does not.
 */
export interface PriceRange {
  readonly validFrom: Date;
  readonly validTo: Date | null;
}

/** One price row of the history (S15, S36). */
export interface Price extends PriceRange {
  readonly id: string;
  readonly businessId: string;
  readonly priceListId: string;
  readonly productId: string;
  /** `null` is a product-level price: it applies to every variant (S36). */
  readonly variantId: string | null;
  readonly unitId: string;
  readonly currency: string;
  /** Exact decimal string; never a `number`. */
  readonly amount: string;
  readonly createdAt: Date;
  /** The user that set the price; the trail records it as well (S16). */
  readonly actorUserId: string;
}

/** The amount and the currency of a price, as the comparison of two of them needs. */
export interface PriceAmountRecord {
  readonly amount: string;
  readonly currency: string;
}

/** The amount and the currency a request sends. */
export interface PriceAmountInput {
  readonly amount: unknown;
  readonly currency: unknown;
}

/**
 * A plain ISO 8601 instant with an explicit timezone: `2026-12-03T12:00:00Z` or
 * `2026-12-03T13:00:00+01:00`, with optional seconds and fraction. A local date
 * and a date without a time are refused, because they mean different instants in
 * two machines.
 */
const INSTANT_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/u;

/** The currency of a price: one of the kernel set, uppercase (S36). */
export function assertPriceCurrency(value: unknown): CurrencyCode {
  if (typeof value !== 'string' || !isSupportedCurrency(value)) {
    throw new InvalidPriceCurrencyError();
  }
  return value;
}

/** Integer and fraction digits of a plain decimal string, leading zeros aside. */
function amountShape(amount: string): { readonly integerDigits: number; readonly scale: number } {
  const [integerPart = '', fractionPart = ''] = amount.replace(/^-/u, '').split('.');
  return { integerDigits: integerPart.replace(/^0+/u, '').length, scale: fractionPart.length };
}

/**
 * Parses and validates the amount of a price (S6, S36): an exact decimal
 * greater than or equal to zero, at most `MAX_MONEY_SCALE` decimal places and
 * `PRICE_AMOUNT_MAX_INTEGER_DIGITS` integer digits, so `numeric(24,8)` stores it.
 *
 * @throws InvalidPriceCurrencyError when the currency is outside the kernel set;
 * `InvalidPriceAmountError` for a `number`, a bad literal, a negative amount or
 * one the column cannot hold.
 */
export function assertPriceAmount(input: PriceAmountInput): Money {
  const currency = assertPriceCurrency(input.currency);

  let money: Money;
  try {
    money = new Money(input.amount as MoneyAmountInput, currency);
  } catch (error) {
    if (error instanceof MoneyError) {
      throw new InvalidPriceAmountError();
    }
    throw error;
  }

  if (money.isNegative()) {
    throw new InvalidPriceAmountError();
  }

  const shape = amountShape(money.amount);
  if (shape.scale > MAX_MONEY_SCALE || shape.integerDigits > PRICE_AMOUNT_MAX_INTEGER_DIGITS) {
    throw new InvalidPriceAmountError();
  }

  return money;
}

/**
 * Reads an instant of a price body or of the resolution query (S36, S38): an ISO
 * 8601 value with a timezone.
 *
 * @throws CatalogValidationError with the message and the field of the instant,
 * so the form shows it next to the right input. The `at` of a resolution has no
 * message of its own in the contract, so it answers the neutral one.
 */
export function parsePriceInstant(value: unknown, field: 'validFrom' | 'validTo' | 'at'): Date {
  const invalid = (): CatalogValidationError =>
    new CatalogValidationError(
      field === 'validFrom'
        ? PRICE_VALIDATION_MESSAGES.priceValidFromInvalid
        : field === 'validTo'
          ? PRICE_VALIDATION_MESSAGES.priceValidToInvalid
          : CATALOG_ERROR_MESSAGES.validation,
      field,
    );

  if (typeof value !== 'string' || !INSTANT_PATTERN.test(value.trim())) {
    throw invalid();
  }

  const instant = new Date(value.trim());
  if (Number.isNaN(instant.getTime())) {
    throw invalid();
  }
  return instant;
}

/**
 * Refuses a range that starts in the past, ends before it starts or ends in the
 * past (S37).
 *
 * @param now the clock instant the use case read once, so one request is judged
 * against one moment even if it takes a while.
 */
export function assertPriceValidity(range: PriceRange, now: Date): void {
  if (range.validFrom.getTime() < now.getTime()) {
    throw new PriceStartsInThePastError();
  }
  if (range.validTo === null) {
    return;
  }
  // The past is checked first: when both rules fail, the person has to fix the
  // end that is already behind the clock, which is the one that cannot be stored.
  if (range.validTo.getTime() < now.getTime()) {
    throw new PriceEndInThePastError();
  }
  if (range.validTo.getTime() <= range.validFrom.getTime()) {
    throw new PriceEndBeforeStartError();
  }
}

/**
 * Refuses closing a price at an instant in the past, at or before its start, or
 * closing one that is already closed (S37): a price that started keeps its
 * amount, and the only change left is its end.
 */
export function assertPriceEndable(range: PriceRange, at: Date, now: Date): void {
  if (range.validTo !== null) {
    throw new PastPriceCannotChangeError();
  }
  if (at.getTime() < now.getTime()) {
    throw new PriceEndInThePastError();
  }
  if (at.getTime() <= range.validFrom.getTime()) {
    throw new PriceEndBeforeStartError();
  }
}

/**
 * The open price of a key closed at the instant the new price starts (S37).
 *
 * @throws PriceEndBeforeStartError when the new start is not later than the open
 * price; `PastPriceCannotChangeError` when the price is already closed.
 */
export function closeOpenPriceAt(range: PriceRange, newStart: Date): PriceRange {
  if (range.validTo !== null) {
    throw new PastPriceCannotChangeError();
  }
  if (newStart.getTime() <= range.validFrom.getTime()) {
    throw new PriceEndBeforeStartError();
  }
  return { validFrom: range.validFrom, validTo: newStart };
}

/** Whether `at` falls inside the half-open range of the price (S36, S38). */
export function priceIsOpenAt(range: PriceRange, at: Date): boolean {
  if (at.getTime() < range.validFrom.getTime()) {
    return false;
  }
  return range.validTo === null || at.getTime() < range.validTo.getTime();
}

/**
 * Whether two amounts are the same price (S37): exact comparison, so the padded
 * `10.00000000` the column returns equals a request of `10`, and the same amount
 * in another currency is a different price.
 */
export function samePriceAmount(left: PriceAmountRecord, right: PriceAmountRecord): boolean {
  return assertPriceAmount(left).equals(assertPriceAmount(right));
}

/**
 * Whether a request with the amount of the open price is that same price (S37),
 * which is the only case the no-op covers.
 *
 * A repeat asks for the price **from now, open ended**: no end and a start that is
 * not later than the clock, and only while the stored row is **already in force**
 * (its start is not later than that same clock). A scheduled row that starts later
 * is not selected by a request that starts earlier: answering it would ignore the
 * requested start and leave the price in force unchanged until the scheduled one
 * begins. Such a request takes the normal path, where closing the open row at an
 * earlier instant is refused (`PriceEndBeforeStartError`) instead of silently
 * succeeding. A bounded `validTo` (a scheduled end) or a start that moves the price
 * is a different price as well, so it takes the normal path and its range is stored
 * instead of silently dropped.
 *
 * A start equal to the one already stored is the repeat of the very row the
 * request describes, so it stays a no-op too: without it, sending the same
 * scheduled creation twice would refuse the second one (`PriceEndBeforeStartError`)
 * instead of answering the price that exists.
 *
 * An absent `validFrom` never reaches this question: the body of `POST /catalog/prices`
 * requires it and the use case refuses it. It means "from now" all the same, which
 * is the case the clock comparison covers.
 */
export function isRepeatOfOpenPrice(request: PriceRange, open: PriceRange, now: Date): boolean {
  if (request.validTo !== null) {
    return false;
  }
  const requestStartsNow = request.validFrom.getTime() <= now.getTime();
  const openIsInForce = open.validFrom.getTime() <= now.getTime();
  if (openIsInForce && requestStartsNow) {
    return true;
  }
  return request.validFrom.getTime() === open.validFrom.getTime();
}

/**
 * The variant of a price key (S36): a product without variants cannot name one, a
 * variant of another product is refused, and a product with variants may have a
 * product-level price (which applies to every variant).
 *
 * An unknown product or variant is `null` here on purpose: the use case answers
 * 404 for it before asking this question.
 */
export function assertPriceTarget(options: {
  readonly productId: string | null;
  readonly variantId: string | null;
  readonly product: { readonly id: string; readonly hasVariants: boolean } | null;
  readonly variant: { readonly id: string; readonly productId: string } | null;
}): void {
  const { productId, variantId, product, variant } = options;

  // A variant names its product (S36): without both, the row cannot be keyed.
  if (variantId !== null && productId === null) {
    throw new PriceVariantRequiredError();
  }
  if (variantId === null || variant === null || product === null) {
    return;
  }
  if (!product.hasVariants) {
    throw new PriceVariantNotAllowedError();
  }
  if (variant.productId !== product.id) {
    throw new PriceVariantForeignError();
  }
}

/** One conversion of the business, read to prove a unit reaches the base unit. */
export interface UnitConversionRef {
  readonly fromUnitId: string;
  readonly toUnitId: string;
}

/**
 * The unit of a price key (S36): the base unit of the product or a unit with a
 * conversion **to** that base unit, which is the direction a sale uses ("one box
 * holds `factor` base units").
 *
 * @throws PriceUnitNotConvertibleError when no stored conversion reaches the base
 * unit in that direction.
 */
export function assertPriceUnitConvertible(options: {
  readonly unitId: string;
  readonly baseUnitId: string;
  readonly conversions: readonly UnitConversionRef[];
}): void {
  const { unitId, baseUnitId, conversions } = options;
  if (unitId === baseUnitId) {
    return;
  }
  const reaches = conversions.some(
    (conversion) => conversion.fromUnitId === unitId && conversion.toUnitId === baseUnitId,
  );
  if (!reaches) {
    throw new PriceUnitNotConvertibleError();
  }
}
