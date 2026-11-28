import Decimal from 'decimal.js';

/**
 * Money: an immutable amount of one currency, exact to the last digit.
 *
 * The kernel type every money path uses (prices, sales, purchases, cash,
 * payroll). It is plain TypeScript: no NestJS, no ORM, no driver, so the domain
 * and the use cases own the value and `npm run check:arch` keeps it that way.
 *
 * Rules this type enforces:
 *
 * 1. **Never a JavaScript `number`.** A `number` is a binary float: `0.1 + 0.2`
 *    is `0.30000000000000004` and `numeric(24,8)` does not fit in 53 bits.
 *    `number` is rejected at runtime and absent from the accepted input types.
 * 2. **40 significant digits.** Decision `docs/decisiones/0001-persistencia.md`:
 *    decimal.js at its default precision (20) loses digits with a
 *    `numeric(24,8)` value, so values are parsed and checked at 40 significant
 *    digits. A value that would need more is refused
 *    (`MoneyPrecisionError`) instead of being silently rounded.
 * 3. **A currency always attached.** Operations never convert: mixing
 *    currencies is a typed error (`CurrencyMismatchError`), not an exchange
 *    rate guessed by the kernel.
 * 4. **Rounding is explicit.** `add` and `subtract` are exact. Every operation
 *    that can produce a fraction (`multiplyBy`, `divideBy`, `round`,
 *    `allocate`) takes the caller's `{ scale, mode }`; there is no default, so
 *    nobody rounds by accident.
 *
 * Two decimal constructors are cloned instead of configuring the global
 * `Decimal`, so this module cannot change the rounding behaviour of any other
 * importer:
 *
 * - `MONEY_DECIMAL` (precision 40) parses input and divides: division is the
 *   only operation whose exact result may have infinite digits, and 40 digits
 *   already sits far beyond any real amount.
 * - `EXACT_DECIMAL` (no practical digit limit) computes addition, subtraction
 *   and multiplication exactly, which is what lets this type *detect* a result
 *   that needs more than 40 digits instead of truncating it quietly.
 */

/**
 * Currencies the kernel accepts. CUP, MLC and USD are the everyday set in Cuba;
 * the rest cover foreign-currency collections and imports. `MLC` is not an ISO
 * 4217 code, but it is a real Cuban currency and the app has to hold it.
 *
 * Adding a currency is one line here: the type `CurrencyCode` derives from this
 * list, so the compiler points at every switch that has to cover it.
 */
export const SUPPORTED_CURRENCIES = [
  'CUP',
  'MLC',
  'USD',
  'EUR',
  'CAD',
  'MXN',
  'RUB',
  'CNY',
  'GBP',
] as const;

/** An uppercase three-letter currency code this kernel accepts. */
export type CurrencyCode = (typeof SUPPORTED_CURRENCIES)[number];

/**
 * What a money amount or a scalar factor may be. `number` is deliberately
 * absent: a JS number is rejected at runtime even when it is a whole one.
 */
export type MoneyAmountInput = string | bigint | Decimal;

/** Significant digits a `Money` value may hold (decision 0001). */
export const MONEY_SIGNIFICANT_DIGITS = 40;

/**
 * Maximum decimal places a rounded amount may keep. It matches the `numeric(*
 * ,8)` columns of decision 0001: money that cannot be stored cannot be produced
 * by the kernel either.
 */
export const MAX_MONEY_SCALE = 8;

/**
 * How a fraction is resolved once the caller picked a scale:
 *
 * - `half-up`: the everyday money mode. `10.005` at 2 places is `10.01`. Use it
 *   for prices, invoices and cash.
 * - `half-even`: banker's rounding. A tie goes to the even digit, so rounding a
 *   long list of amounts does not drift upward. Use it for aggregates and
 *   reports.
 * - `down`: toward zero. `-10.005` is `-10.00`. Use it when the business rule
 *   says the customer gets the truncated part.
 * - `up`: away from zero.
 * - `floor`: toward minus infinity, `ceil`: toward plus infinity. Unlike the
 *   previous two they are asymmetric for negative amounts.
 */
export type RoundingMode = 'half-up' | 'half-even' | 'down' | 'up' | 'floor' | 'ceil';

/**
 * An explicit rounding decision. `scale` is the number of decimal places kept
 * (0 to `MAX_MONEY_SCALE`); `mode` says what happens to the rest. There is no
 * default anywhere in this module: a caller that cannot state both is asking
 * the kernel to round behind its back.
 */
export interface Rounding {
  readonly scale: number;
  readonly mode: RoundingMode;
}

/**
 * The shape a `numeric` column stores: the amount as an exact decimal string
 * plus the currency code. No `number`, no float, no locale formatting.
 */
export interface MoneyRecord {
  readonly amount: string;
  readonly currency: string;
}

/** Base of every typed error this module raises, so callers can catch one type. */
export abstract class MoneyError extends Error {
  /** Stable machine-readable code for the HTTP error envelope. */
  abstract readonly code: string;

  protected constructor(message: string) {
    super(message);
    this.name = this.constructor.name;
  }
}

/** The input is not an exact decimal amount (a JS number, a bad literal, …). */
export class InvalidMoneyInputError extends MoneyError {
  readonly code = 'MONEY_INVALID_INPUT';

  constructor(message: string) {
    super(message);
  }
}

/** The currency code is not one this kernel supports. */
export class UnsupportedCurrencyError extends MoneyError {
  readonly code = 'MONEY_UNSUPPORTED_CURRENCY';

  constructor(currency: string) {
    super(
      `"${currency}" is not a supported currency. Supported codes: ${SUPPORTED_CURRENCIES.join(', ')}.`,
    );
  }
}

/** An operation was asked to combine money of two different currencies. */
export class CurrencyMismatchError extends MoneyError {
  readonly code = 'MONEY_CURRENCY_MISMATCH';

  constructor(
    readonly left: string,
    readonly right: string,
  ) {
    super(`Money of different currencies cannot be combined: ${left} and ${right}.`);
  }
}

/** The caller did not state a usable rounding rule. */
export class InvalidRoundingError extends MoneyError {
  readonly code = 'MONEY_INVALID_ROUNDING';

  constructor(message: string) {
    super(message);
  }
}

/** The result would need more significant digits than a value may hold. */
export class MoneyPrecisionError extends MoneyError {
  readonly code = 'MONEY_PRECISION';

  constructor(significantDigits: number) {
    super(
      `The result needs ${significantDigits} significant digits and money holds at most ${MONEY_SIGNIFICANT_DIGITS}. Round or rescale explicitly before continuing.`,
    );
  }
}

/** Division by zero, which has no money value. */
export class MoneyDivisionByZeroError extends MoneyError {
  readonly code = 'MONEY_DIVISION_BY_ZERO';

  constructor() {
    super('Money cannot be divided by zero.');
  }
}

/** An allocation was asked for an impossible split. */
export class InvalidAllocationError extends MoneyError {
  readonly code = 'MONEY_INVALID_ALLOCATION';

  constructor(message: string) {
    super(message);
  }
}

/**
 * Plain decimal literal: optional sign, digits, optional fraction, optional
 * exponent. Hex (`0x1f`), separators (`1_000`), a bare point (`.5`) and the
 * `NaN`/`Infinity` literals decimal.js would accept are all refused, because
 * they are almost always a formatting bug upstream.
 */
const DECIMAL_LITERAL = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

const MONEY_DECIMAL = Decimal.clone({
  precision: MONEY_SIGNIFICANT_DIGITS,
  // Never use exponential notation: `toString()` has to be valid `numeric`
  // input for the persistence layer.
  toExpPos: 1e9,
  toExpNeg: -1e9,
});

const EXACT_DECIMAL = Decimal.clone({
  precision: 1e9,
  toExpPos: 1e9,
  toExpNeg: -1e9,
});

const ROUNDING_MODES: Readonly<Record<RoundingMode, Decimal.Rounding>> = {
  'half-up': Decimal.ROUND_HALF_UP,
  'half-even': Decimal.ROUND_HALF_EVEN,
  down: Decimal.ROUND_DOWN,
  up: Decimal.ROUND_UP,
  floor: Decimal.ROUND_FLOOR,
  ceil: Decimal.ROUND_CEIL,
};

/** Whether `currency` is one of `SUPPORTED_CURRENCIES`. */
export function isSupportedCurrency(currency: string): currency is CurrencyCode {
  return (SUPPORTED_CURRENCIES as readonly string[]).includes(currency);
}

function readCurrency(currency: unknown): CurrencyCode {
  if (typeof currency !== 'string' || !isSupportedCurrency(currency)) {
    throw new UnsupportedCurrencyError(String(currency));
  }
  return currency;
}

function isValidScale(scale: unknown): scale is number {
  return (
    typeof scale === 'number' &&
    Number.isSafeInteger(scale) &&
    scale >= 0 &&
    scale <= MAX_MONEY_SCALE
  );
}

function readScale(scale: unknown): number {
  if (!isValidScale(scale)) {
    throw new InvalidRoundingError(
      `scale must be a whole number of decimal places between 0 and ${MAX_MONEY_SCALE}.`,
    );
  }
  return scale;
}

function readRounding(rounding: unknown): { scale: number; mode: Decimal.Rounding } {
  if (typeof rounding !== 'object' || rounding === null) {
    throw new InvalidRoundingError(
      'this operation can produce a fraction and needs an explicit rounding rule: { scale, mode }.',
    );
  }

  const { scale, mode } = rounding as { scale?: unknown; mode?: unknown };
  const readScaleValue = readScale(scale);

  if (typeof mode !== 'string' || !(mode in ROUNDING_MODES)) {
    throw new InvalidRoundingError(
      `mode must be one of ${Object.keys(ROUNDING_MODES).join(', ')}; received "${String(mode)}".`,
    );
  }

  return { scale: readScaleValue, mode: ROUNDING_MODES[mode as RoundingMode] };
}

/** Refuses a non-finite value or one that would not fit in 40 significant digits. */
function assertRepresentable(value: Decimal, field: string): Decimal {
  if (!value.isFinite()) {
    throw new InvalidMoneyInputError(`${field} must be a finite decimal.`);
  }

  const significantDigits = value.isZero() ? 0 : value.precision();
  if (significantDigits > MONEY_SIGNIFICANT_DIGITS) {
    throw new MoneyPrecisionError(significantDigits);
  }

  return value;
}

/** Parses an amount or scalar into an exact decimal, refusing `number`. */
function parseExact(input: unknown, field: string): Decimal {
  if (typeof input === 'number') {
    throw new InvalidMoneyInputError(
      `${field} is a JavaScript number; money amounts are exact decimals. Pass a decimal string, a bigint or a Decimal.`,
    );
  }

  if (typeof input === 'bigint') {
    return assertRepresentable(new EXACT_DECIMAL(input.toString()), field);
  }

  if (Decimal.isDecimal(input)) {
    // Reading the string (not the internals) keeps a Decimal built with any
    // other precision setting exact: what it holds is what it wrote down.
    return assertRepresentable(new EXACT_DECIMAL(input.toString()), field);
  }

  if (typeof input === 'string') {
    if (!DECIMAL_LITERAL.test(input)) {
      throw new InvalidMoneyInputError(
        `${field} "${input}" is not a plain decimal literal; write digits with an optional point, sign and exponent.`,
      );
    }
    return assertRepresentable(new EXACT_DECIMAL(input), field);
  }

  throw new InvalidMoneyInputError(
    `${field} must be a decimal string, a bigint or a Decimal; received ${typeof input}.`,
  );
}

function roundTo(value: Decimal, rule: { scale: number; mode: Decimal.Rounding }): Decimal {
  return value.toDecimalPlaces(rule.scale, rule.mode);
}

/**
 * An exact amount of a single currency.
 *
 * ```ts
 * const price = new Money('19.99', 'CUP');
 * const total = price.multiplyBy('3', { scale: 2, mode: 'half-up' }); // 59.97
 * total.toRecord(); // { amount: '59.97', currency: 'CUP' }
 * ```
 */
export class Money {
  readonly #value: Decimal;

  /** The currency this amount is expressed in; it never changes. */
  readonly currency: CurrencyCode;

  /**
   * @param amount a decimal string, a `bigint` or a `Decimal`; never a `number`
   * @param currency a supported three-letter currency code
   */
  constructor(amount: MoneyAmountInput, currency: CurrencyCode) {
    this.currency = readCurrency(currency);
    this.#value = parseExact(amount, 'amount');
    Object.freeze(this);
  }

  /** The amount as an exact plain decimal string (valid `numeric` input). */
  get amount(): string {
    return this.#value.toString();
  }

  /** The zero of a currency, useful as the start of a sum. */
  static zero(currency: CurrencyCode): Money {
    return new Money('0', currency);
  }

  /** Reads back the shape produced by `toRecord()`. */
  static fromRecord(record: MoneyRecord): Money {
    return new Money(record.amount, record.currency as CurrencyCode);
  }

  /** Exact sum. The result keeps this currency or the call is refused. */
  add(other: Money): Money {
    const same = this.sameCurrency(other);
    return new Money(this.#value.plus(same.#value), this.currency);
  }

  /** Exact difference. The result keeps this currency or the call is refused. */
  subtract(other: Money): Money {
    const same = this.sameCurrency(other);
    return new Money(this.#value.minus(same.#value), this.currency);
  }

  /** The same amount with the opposite sign. */
  negate(): Money {
    return new Money(this.#value.negated(), this.currency);
  }

  /** The same magnitude with a positive sign. */
  abs(): Money {
    return new Money(this.#value.abs(), this.currency);
  }

  /**
   * Multiplies by a scalar (a quantity, a tax factor) and rounds the result
   * with the rule the caller states. A tax of 16 % on 19.99 is
   * `multiplyBy('0.16', { scale: 2, mode: 'half-up' })`.
   */
  multiplyBy(factor: MoneyAmountInput, rounding: Rounding): Money {
    const rule = readRounding(rounding);
    const scalar = parseExact(factor, 'factor');

    // Exact product first: the guard then sees the real digit count and can
    // refuse instead of letting decimal.js round at 40 digits silently.
    return new Money(roundTo(this.#value.times(scalar), rule), this.currency);
  }

  /**
   * Divides by a non-zero scalar and rounds the result with the rule the caller
   * states. Splitting an amount among people is `allocate`, not this.
   */
  divideBy(divisor: MoneyAmountInput, rounding: Rounding): Money {
    const rule = readRounding(rounding);
    const scalar = parseExact(divisor, 'divisor');

    if (scalar.isZero()) {
      throw new MoneyDivisionByZeroError();
    }

    // Division may not terminate, so it runs on the 40-digit constructor and
    // the explicit rounding decides the stored value.
    const quotient = new MONEY_DECIMAL(this.amount).dividedBy(new MONEY_DECIMAL(scalar.toString()));

    return new Money(roundTo(quotient, rule), this.currency);
  }

  /** Applies an explicit rounding rule without changing anything else. */
  round(rounding: Rounding): Money {
    const rule = readRounding(rounding);
    return new Money(roundTo(this.#value, rule), this.currency);
  }

  /** `-1`, `0` or `1`. Ordering across currencies is refused. */
  compare(other: Money): -1 | 0 | 1 {
    const order = this.#value.comparedTo(this.sameCurrency(other).#value);

    if (order < 0) {
      return -1;
    }
    if (order > 0) {
      return 1;
    }
    return 0;
  }

  /**
   * Value equality, so `10.00 CUP` equals `10 CUP`. Money of another currency
   * is unequal rather than an error: asking "is this the same amount?" is a
   * safe question, while ordering or adding across currencies is not.
   */
  equals(other: Money): boolean {
    return (
      other instanceof Money && other.currency === this.currency && this.#value.equals(other.#value)
    );
  }

  isZero(): boolean {
    return this.#value.isZero();
  }

  isPositive(): boolean {
    return this.#value.gt(0);
  }

  isNegative(): boolean {
    return this.#value.lt(0);
  }

  /**
   * Splits the amount into `parts` shares of `scale` decimal places, giving the
   * leftover minor units to the first shares, and loses nothing: the shares add
   * up to this amount exactly. The amount must already fit `scale`; rounding is
   * the caller's decision (`round()` / `multiplyBy()`), never a side effect of
   * splitting.
   *
   * `10.00 CUP` among three people is `3.34`, `3.33`, `3.33`.
   */
  allocate(parts: number, scale: number): readonly Money[] {
    if (!isValidScale(scale)) {
      throw new InvalidAllocationError(
        `scale must be a whole number of decimal places between 0 and ${MAX_MONEY_SCALE}.`,
      );
    }
    if (typeof parts !== 'number' || !Number.isSafeInteger(parts) || parts < 1) {
      throw new InvalidAllocationError(
        `parts must be a whole number of at least 1; received ${parts}.`,
      );
    }
    if (this.#value.decimalPlaces() > scale) {
      throw new InvalidAllocationError(
        `${this.amount} has more than ${scale} decimal places; round it explicitly before splitting it.`,
      );
    }

    const minorUnitsPerUnit = new EXACT_DECIMAL(10).pow(scale);
    const scaled = this.#value.times(minorUnitsPerUnit);
    const magnitude = scaled.abs();
    const smallestShare = magnitude.dividedToIntegerBy(parts);
    // A count of minor units (always below `parts`), never a money amount.
    const leftoverUnits = magnitude.minus(smallestShare.times(parts)).toNumber();

    const shares: Money[] = [];
    for (let index = 0; index < parts; index += 1) {
      const units = index < leftoverUnits ? smallestShare.plus(1) : smallestShare;
      const signedUnits = scaled.isNegative() ? units.negated() : units;
      const share = signedUnits.dividedBy(minorUnitsPerUnit);

      shares.push(new Money(share, this.currency));
    }

    return Object.freeze(shares);
  }

  /** The persistence shape: exact decimal string plus currency code. */
  toRecord(): MoneyRecord {
    return { amount: this.amount, currency: this.currency };
  }

  /** `JSON.stringify(money)` produces the same shape as `toRecord()`. */
  toJSON(): MoneyRecord {
    return this.toRecord();
  }

  private sameCurrency(other: Money): Money {
    if (!(other instanceof Money)) {
      throw new InvalidMoneyInputError('expected a Money value.');
    }
    if (other.currency !== this.currency) {
      throw new CurrencyMismatchError(this.currency, other.currency);
    }
    return other;
  }
}
