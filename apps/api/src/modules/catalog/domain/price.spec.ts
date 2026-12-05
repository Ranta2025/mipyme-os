import { describe, expect, it } from 'vitest';
import { PRICE_AMOUNT_MAX_INTEGER_DIGITS, PRICE_AMOUNT_MAX_SCALE } from '@mipyme-os/contracts';
import { MAX_MONEY_SCALE, Money } from '../../../kernel/money';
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
import {
  assertPriceAmount,
  assertPriceCurrency,
  assertPriceEndable,
  assertPriceTarget,
  assertPriceUnitConvertible,
  assertPriceValidity,
  closeOpenPriceAt,
  isRepeatOfOpenPrice,
  parsePriceInstant,
  priceIsOpenAt,
  samePriceAmount,
} from './price';

/**
 * The rules of one price (S4, S36, S37): an exact amount of one currency and a
 * half-open validity range. They are plain TypeScript and every failure checks
 * its own class, because the interface maps the class to the HTTP answer.
 */

const NOW = new Date('2026-12-03T12:00:00.000Z');
const at = (instant: string): Date => new Date(instant);

describe('the amount and the currency of a price (S36)', () => {
  it('keeps the contract bounds equal to the kernel and to numeric(24,8)', () => {
    // One source of truth for the number, proven in both places: the kernel
    // holds the money scale and the contract states the same value, and
    // `numeric(24,8)` holds 16 integer digits.
    expect(PRICE_AMOUNT_MAX_SCALE).toBe(MAX_MONEY_SCALE);
    expect(PRICE_AMOUNT_MAX_INTEGER_DIGITS).toBe(16);
  });

  it('reads an exact decimal into a Money of that currency', () => {
    const price = assertPriceAmount({ amount: '19.99', currency: 'CUP' });

    expect(price).toBeInstanceOf(Money);
    expect(price.amount).toBe('19.99');
    expect(price.currency).toBe('CUP');
    // The padded form PostgreSQL returns is the same amount, not a bigger one:
    // `Money` writes the exact value and drops the padding of the column.
    expect(assertPriceAmount({ amount: '19.99000000', currency: 'CUP' }).equals(price)).toBe(true);
  });

  it('accepts zero, and the exponent notation of an exact decimal', () => {
    expect(assertPriceAmount({ amount: '0', currency: 'USD' }).isZero()).toBe(true);
    expect(assertPriceAmount({ amount: '1e3', currency: 'MLC' }).amount).toBe('1000');
  });

  it('refuses a JavaScript number, a negative amount and a bad literal', () => {
    for (const amount of [19.99, '-1', '0.1.2', '10,50', '', 'NaN', 'Infinity']) {
      expect(() => assertPriceAmount({ amount, currency: 'CUP' }), String(amount)).toThrow(
        InvalidPriceAmountError,
      );
    }
  });

  it('refuses an amount the numeric(24,8) column cannot store', () => {
    // Nine decimal places is one more than the scale of the column.
    expect(() => assertPriceAmount({ amount: '0.000000001', currency: 'CUP' })).toThrow(
      InvalidPriceAmountError,
    );
    // Seventeen integer digits is one more than numeric(24,8) holds.
    expect(() => assertPriceAmount({ amount: '12345678901234567', currency: 'CUP' })).toThrow(
      InvalidPriceAmountError,
    );
    // Sixteen integer digits and eight decimals still fit.
    expect(assertPriceAmount({ amount: '1234567890123456.12345678', currency: 'CUP' }).amount).toBe(
      '1234567890123456.12345678',
    );
  });

  it('refuses a currency outside the kernel set, whatever its case', () => {
    for (const currency of ['XXX', 'cup', 'CUP ', '', 42]) {
      expect(() => assertPriceCurrency(currency), String(currency)).toThrow(
        InvalidPriceCurrencyError,
      );
    }
    for (const currency of ['CUP', 'MLC', 'USD', 'EUR', 'CAD', 'MXN', 'RUB', 'CNY', 'GBP']) {
      expect(assertPriceCurrency(currency)).toBe(currency);
    }
  });

  it('answers a bad amount with the currency that came with it', () => {
    // The currency is refused first: an amount of no currency is not a price.
    expect(() => assertPriceAmount({ amount: '10', currency: 'XXX' })).toThrow(
      InvalidPriceCurrencyError,
    );
  });
});

describe('the validity range of a price (S36, S37)', () => {
  it('refuses a start in the past and accepts the clock instant itself', () => {
    expect(() =>
      assertPriceValidity({ validFrom: at('2026-12-03T11:59:59.999Z'), validTo: null }, NOW),
    ).toThrow(PriceStartsInThePastError);
    expect(() => assertPriceValidity({ validFrom: NOW, validTo: null }, NOW)).not.toThrow();
    expect(() =>
      assertPriceValidity({ validFrom: at('2026-12-04T00:00:00.000Z'), validTo: null }, NOW),
    ).not.toThrow();
  });

  it('refuses an end that is not later than the start', () => {
    for (const validTo of ['2026-12-05T00:00:00.000Z', '2026-12-04T00:00:00.000Z']) {
      expect(
        () =>
          assertPriceValidity(
            { validFrom: at('2026-12-06T00:00:00.000Z'), validTo: at(validTo) },
            NOW,
          ),
        validTo,
      ).toThrow(PriceEndBeforeStartError);
    }
  });

  it('refuses an end in the past', () => {
    expect(() =>
      assertPriceValidity(
        { validFrom: at('2026-12-04T00:00:00.000Z'), validTo: at('2026-12-03T11:00:00.000Z') },
        NOW,
      ),
    ).toThrow(PriceEndInThePastError);
  });

  it('closes an open price at the instant the new one starts', () => {
    const closed = closeOpenPriceAt(
      { validFrom: at('2026-12-01T00:00:00.000Z'), validTo: null },
      at('2026-12-10T00:00:00.000Z'),
    );

    expect(closed.validFrom).toEqual(at('2026-12-01T00:00:00.000Z'));
    expect(closed.validTo).toEqual(at('2026-12-10T00:00:00.000Z'));
  });

  it('refuses to close a price at or before its start, or a price already closed', () => {
    const open = { validFrom: at('2026-12-10T00:00:00.000Z'), validTo: null };
    expect(() => closeOpenPriceAt(open, at('2026-12-10T00:00:00.000Z'))).toThrow(
      PriceEndBeforeStartError,
    );
    expect(() =>
      closeOpenPriceAt(
        { validFrom: at('2026-12-01T00:00:00.000Z'), validTo: at('2026-12-02T00:00:00.000Z') },
        at('2026-12-10T00:00:00.000Z'),
      ),
    ).toThrow(PastPriceCannotChangeError);
  });

  it('keeps the range half open: the start belongs to it, the end does not', () => {
    const range = {
      validFrom: at('2026-12-01T00:00:00.000Z'),
      validTo: at('2026-12-10T00:00:00.000Z'),
    };

    expect(priceIsOpenAt(range, at('2026-12-01T00:00:00.000Z'))).toBe(true);
    expect(priceIsOpenAt(range, at('2026-12-09T23:59:59.999Z'))).toBe(true);
    expect(priceIsOpenAt(range, at('2026-12-10T00:00:00.000Z'))).toBe(false);
    expect(priceIsOpenAt({ ...range, validTo: null }, at('2030-01-01T00:00:00.000Z'))).toBe(true);
  });
});

describe('ending a price (S37)', () => {
  const open = { validFrom: at('2026-12-01T00:00:00.000Z'), validTo: null };

  it('ends an open price at an instant that is not in the past', () => {
    expect(() => assertPriceEndable(open, NOW, NOW)).not.toThrow();
    expect(() => assertPriceEndable(open, at('2027-01-01T00:00:00.000Z'), NOW)).not.toThrow();
  });

  it('refuses an end in the past', () => {
    expect(() => assertPriceEndable(open, at('2026-12-03T11:59:59.999Z'), NOW)).toThrow(
      PriceEndInThePastError,
    );
  });

  it('refuses an end before the price starts, and a price that is already closed', () => {
    expect(() => assertPriceEndable(open, at('2026-11-30T00:00:00.000Z'), NOW)).toThrow(
      PriceEndInThePastError,
    );
    expect(() =>
      assertPriceEndable(
        { validFrom: at('2027-01-01T00:00:00.000Z'), validTo: null },
        at('2026-12-20T00:00:00.000Z'),
        NOW,
      ),
    ).toThrow(PriceEndBeforeStartError);
    expect(() =>
      assertPriceEndable(
        { validFrom: at('2026-12-01T00:00:00.000Z'), validTo: at('2026-12-02T00:00:00.000Z') },
        at('2027-01-01T00:00:00.000Z'),
        NOW,
      ),
    ).toThrow(PastPriceCannotChangeError);
  });
});

describe('repeating the current open price (S37)', () => {
  it('compares exact amounts, padded decimals included', () => {
    expect(
      samePriceAmount(
        { amount: '10.00000000', currency: 'CUP' },
        { amount: '10', currency: 'CUP' },
      ),
    ).toBe(true);
    expect(
      samePriceAmount(
        { amount: '10.00000000', currency: 'CUP' },
        { amount: '10.00000001', currency: 'CUP' },
      ),
    ).toBe(false);
  });

  it('treats another currency as a different price, and a bad one as an error', () => {
    expect(
      samePriceAmount({ amount: '10', currency: 'CUP' }, { amount: '10', currency: 'USD' }),
    ).toBe(false);
    expect(() =>
      samePriceAmount({ amount: '10', currency: 'XXX' }, { amount: '10', currency: 'CUP' }),
    ).toThrow(InvalidPriceCurrencyError);
    expect(() =>
      samePriceAmount({ amount: '-1', currency: 'CUP' }, { amount: '10', currency: 'CUP' }),
    ).toThrow(InvalidPriceAmountError);
  });

  it('treats a from-now open-ended request as the repeat of a price already in force', () => {
    expect(
      isRepeatOfOpenPrice(
        { validFrom: NOW, validTo: null },
        { validFrom: at('2026-12-01T00:00:00.000Z'), validTo: null },
        NOW,
      ),
    ).toBe(true);
  });

  it('is not a repeat when the stored open price has not started yet', () => {
    // S37: a row that starts later than the clock is not selected by a request
    // that starts now; answering it would ignore the requested start and leave
    // the price in force unchanged.
    expect(
      isRepeatOfOpenPrice(
        { validFrom: NOW, validTo: null },
        { validFrom: at('2026-12-05T00:00:00.000Z'), validTo: null },
        NOW,
      ),
    ).toBe(false);
  });

  it('treats the stored start of a scheduled price as the repeat of that row', () => {
    const scheduled = at('2026-12-05T00:00:00.000Z');
    expect(
      isRepeatOfOpenPrice(
        { validFrom: scheduled, validTo: null },
        { validFrom: scheduled, validTo: null },
        NOW,
      ),
    ).toBe(true);
  });

  it('is not a repeat when the request bounds the end', () => {
    expect(
      isRepeatOfOpenPrice(
        { validFrom: at('2026-12-04T00:00:00.000Z'), validTo: at('2026-12-05T00:00:00.000Z') },
        { validFrom: at('2026-12-01T00:00:00.000Z'), validTo: null },
        NOW,
      ),
    ).toBe(false);
  });
});

describe('the instants of a price body (S36)', () => {
  it('reads an ISO instant with a timezone', () => {
    expect(parsePriceInstant('2026-12-03T12:00:00.000Z', 'validFrom')).toEqual(NOW);
    expect(parsePriceInstant('2026-12-03T13:00:00+01:00', 'validFrom')).toEqual(NOW);
    expect(parsePriceInstant('2026-12-03T12:00:00Z', 'validFrom')).toEqual(NOW);
  });

  it('refuses a local date, a date without a time and a bare number', () => {
    for (const value of ['2026-12-03', '2026-12-03T12:00:00', '03/12/2026', 1767225600000]) {
      expect(() => parsePriceInstant(value, 'validFrom'), String(value)).toThrow(
        CatalogValidationError,
      );
    }
    try {
      parsePriceInstant('nope', 'validTo');
    } catch (error) {
      expect(error).toBeInstanceOf(CatalogValidationError);
      expect((error as CatalogValidationError).field).toBe('validTo');
    }
  });
});

describe('the variant of a price key (S36)', () => {
  const product = { id: 'p1', hasVariants: true };
  const variant = { id: 'v1', productId: 'p1' };

  it('accepts a variant of the product and a product-level price as well', () => {
    expect(() =>
      assertPriceTarget({ productId: 'p1', variantId: 'v1', product, variant }),
    ).not.toThrow();
    // A product with variants may have a price that applies to every variant.
    expect(() =>
      assertPriceTarget({ productId: 'p1', variantId: null, product, variant: null }),
    ).not.toThrow();
  });

  it('refuses a variant on a product without variants', () => {
    expect(() =>
      assertPriceTarget({
        productId: 'p2',
        variantId: 'v1',
        product: { id: 'p2', hasVariants: false },
        variant: { id: 'v1', productId: 'p2' },
      }),
    ).toThrow(PriceVariantNotAllowedError);
  });

  it('refuses a variant of another product', () => {
    expect(() =>
      assertPriceTarget({
        productId: 'p1',
        variantId: 'v2',
        product,
        variant: { id: 'v2', productId: 'p2' },
      }),
    ).toThrow(PriceVariantForeignError);
  });

  it('refuses a variant that names no product', () => {
    expect(() =>
      assertPriceTarget({ productId: null, variantId: 'v1', product: null, variant }),
    ).toThrow(PriceVariantRequiredError);
  });
});

describe('the unit of a price key (S36)', () => {
  it('accepts the base unit itself', () => {
    expect(() =>
      assertPriceUnitConvertible({ unitId: 'u1', baseUnitId: 'u1', conversions: [] }),
    ).not.toThrow();
  });

  it('accepts a unit with a conversion to the base unit, in that direction only', () => {
    const conversion = { fromUnitId: 'box', toUnitId: 'u1' };
    expect(() =>
      assertPriceUnitConvertible({ unitId: 'box', baseUnitId: 'u1', conversions: [conversion] }),
    ).not.toThrow();
    // The reverse pair is a different conversion and does not price a box.
    expect(() =>
      assertPriceUnitConvertible({
        unitId: 'u1',
        baseUnitId: 'box',
        conversions: [conversion],
      }),
    ).toThrow(PriceUnitNotConvertibleError);
  });

  it('refuses a unit with no path to the base unit', () => {
    expect(() =>
      assertPriceUnitConvertible({ unitId: 'kg', baseUnitId: 'u1', conversions: [] }),
    ).toThrow(PriceUnitNotConvertibleError);
  });
});
