import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import {
  CurrencyMismatchError,
  InvalidAllocationError,
  InvalidMoneyInputError,
  InvalidRoundingError,
  Money,
  MoneyDivisionByZeroError,
  MoneyError,
  MoneyPrecisionError,
  UnsupportedCurrencyError,
  type CurrencyCode,
  type MoneyAmountInput,
  type Rounding,
} from './money';

/**
 * Contract of the kernel `Money` value object.
 *
 * Everything here runs in memory: no Nest container, no database, no clock. The
 * rules asserted are the ones an accounting path depends on: exact decimal
 * arithmetic (never `number`), a currency always attached, no operation across
 * currencies, and rounding that only happens when the caller asks for it.
 */

const halfUp2: Rounding = { scale: 2, mode: 'half-up' };
const halfEven2: Rounding = { scale: 2, mode: 'half-even' };
const down2: Rounding = { scale: 2, mode: 'down' };
const up2: Rounding = { scale: 2, mode: 'up' };
const floor2: Rounding = { scale: 2, mode: 'floor' };
const ceil2: Rounding = { scale: 2, mode: 'ceil' };

describe('Money: construction and validation', () => {
  it('keeps the exact decimal and the currency it was built with', () => {
    const money = new Money('10.5', 'CUP');

    expect(money.amount).toBe('10.5');
    expect(money.currency).toBe('CUP');
  });

  it('writes the canonical decimal: the value, without padding zeros', () => {
    // A numeric column stores a value, not a written shape: 10.50 and 10.5 are
    // the same amount, and the display scale is the UI's decision, not the VO's.
    expect(new Money('010.500', 'CUP').amount).toBe('10.5');
    expect(new Money('10.50', 'CUP').equals(new Money('10.5', 'CUP'))).toBe(true);
  });

  it('builds from a bigint without going through a float', () => {
    expect(new Money(250n, 'CUP').amount).toBe('250');
  });

  it('builds from a decimal.js value of any precision setting', () => {
    // Default decimal.js precision is 20; the value is consumed exactly.
    expect(new Money(new Decimal('1234567890123456.12345678'), 'CUP').amount).toBe(
      '1234567890123456.12345678',
    );
  });

  it('keeps every digit of a numeric(24,8) amount', () => {
    const amount = '1234567890123456.12345678';

    expect(new Money(amount, 'CUP').amount).toBe(amount);
  });

  it('adds 0.1 and 0.2 without binary float noise', () => {
    expect(new Money('0.1', 'CUP').add(new Money('0.2', 'CUP')).amount).toBe('0.3');
  });

  it('builds the zero of a currency', () => {
    const zero = Money.zero('MLC');

    expect(zero.amount).toBe('0');
    expect(zero.isZero()).toBe(true);
  });

  it('rejects a JavaScript number, even a whole one', () => {
    expect(() => new Money(10 as unknown as string, 'CUP')).toThrow(InvalidMoneyInputError);
    expect(() => new Money(10 as unknown as string, 'CUP')).toThrow(/JavaScript number/);
    // The classic float trap: 0.1 + 0.2 is not 0.3 as a number.
    expect(() => new Money((0.1 + 0.2) as unknown as string, 'CUP')).toThrow(
      InvalidMoneyInputError,
    );
  });

  it.each(['', ' ', 'abc', '12,34', '0x1f', 'NaN', 'Infinity', '1e', '.5', '10.', '1_000'])(
    'rejects the amount literal %j',
    (literal) => {
      expect(() => new Money(literal, 'CUP')).toThrow(InvalidMoneyInputError);
    },
  );

  it('rejects a value that is not an amount at all', () => {
    const notAnAmount: unknown[] = [null, undefined, true, {}, [], Symbol('1')];

    for (const input of notAnAmount) {
      expect(() => new Money(input as MoneyAmountInput, 'CUP')).toThrow(InvalidMoneyInputError);
    }
  });

  it('rejects a currency that is not a supported three-letter code', () => {
    expect(() => new Money('1.00', 'XYZ' as CurrencyCode)).toThrow(UnsupportedCurrencyError);
    expect(() => new Money('1.00', 'cup' as CurrencyCode)).toThrow(UnsupportedCurrencyError);
  });

  it('rejects an amount with more than 40 significant digits instead of rounding it silently', () => {
    expect(() => new Money('9'.repeat(41), 'CUP')).toThrow(MoneyPrecisionError);
    expect(new Money('9'.repeat(40), 'CUP').amount).toBe('9'.repeat(40));
  });

  it('is immutable', () => {
    const money = new Money('10.00', 'CUP');

    expect(Object.isFrozen(money)).toBe(true);
    expect(() => {
      (money as unknown as Record<string, unknown>)['currency'] = 'USD';
    }).toThrow();
    expect(money.currency).toBe('CUP');

    money.add(new Money('5.00', 'CUP'));

    expect(money.amount).toBe('10');
  });
});

describe('Money: add and subtract', () => {
  it('adds and subtracts exactly, keeping the currency', () => {
    const total = new Money('10.00', 'CUP').add(new Money('5.25', 'CUP'));

    expect(total.amount).toBe('15.25');
    expect(total.currency).toBe('CUP');
    expect(total.subtract(new Money('0.25', 'CUP')).amount).toBe('15');
  });

  it('keeps large amounts exact', () => {
    const base = new Money('1234567890123456.12345678', 'CUP');

    expect(base.add(new Money('0.00000001', 'CUP')).amount).toBe('1234567890123456.12345679');
    expect(base.subtract(new Money('1234567890123456.12345678', 'CUP')).isZero()).toBe(true);
  });

  it('does not leave float residue after a chain of operations', () => {
    const one = new Money('0.1', 'CUP').add(new Money('0.2', 'CUP'));

    expect(one.subtract(new Money('0.3', 'CUP')).isZero()).toBe(true);
    expect(one.subtract(new Money('0.3', 'CUP')).amount).toBe('0');
  });

  it('refuses to add or subtract money of different currencies', () => {
    const cup = new Money('10.00', 'CUP');
    const usd = new Money('10.00', 'USD');

    expect(() => cup.add(usd)).toThrow(CurrencyMismatchError);
    expect(() => cup.subtract(usd)).toThrow(/CUP/);
    expect(() => cup.add(usd)).toThrow(MoneyError);
  });

  it('refuses an exact result that would need more than 40 significant digits', () => {
    const large = new Money('9'.repeat(40), 'CUP');

    expect(() => large.add(large)).toThrow(MoneyPrecisionError);
  });

  it('negates and takes the absolute value', () => {
    expect(new Money('5.00', 'CUP').negate().amount).toBe('-5');
    expect(new Money('-5.00', 'CUP').abs().amount).toBe('5');
  });
});

describe('Money: multiply and divide with explicit rounding', () => {
  it('requires a rounding rule: nothing is rounded silently', () => {
    const money = new Money('10.005', 'CUP');

    expect(() => money.multiplyBy('2', undefined as unknown as Rounding)).toThrow(
      InvalidRoundingError,
    );
    expect(() => money.divideBy('2', undefined as unknown as Rounding)).toThrow(
      InvalidRoundingError,
    );
  });

  it('rejects a rounding rule with an impossible scale or an unknown mode', () => {
    const money = new Money('10.00', 'CUP');

    expect(() => money.multiplyBy('2', { scale: -1, mode: 'half-up' })).toThrow(
      InvalidRoundingError,
    );
    expect(() => money.multiplyBy('2', { scale: 9, mode: 'half-up' })).toThrow(
      InvalidRoundingError,
    );
    expect(() => money.multiplyBy('2', { scale: 1.5, mode: 'half-up' })).toThrow(
      InvalidRoundingError,
    );
    expect(() =>
      money.multiplyBy('2', { scale: 2, mode: 'banker' as unknown as Rounding['mode'] }),
    ).toThrow(InvalidRoundingError);
  });

  it('multiplies by a scalar and rounds with the mode the caller chose', () => {
    expect(new Money('19.99', 'CUP').multiplyBy('3', halfUp2).amount).toBe('59.97');
    expect(new Money('10.005', 'CUP').multiplyBy('1', halfUp2).amount).toBe('10.01');
    expect(new Money('10.005', 'CUP').multiplyBy('1', halfEven2).amount).toBe('10');
    expect(new Money('10.005', 'CUP').multiplyBy('1', down2).amount).toBe('10');
    expect(new Money('10.005', 'CUP').multiplyBy('1', up2).amount).toBe('10.01');
  });

  it('rounds negatives according to the chosen mode', () => {
    const negative = new Money('-10.005', 'CUP');

    expect(negative.multiplyBy('1', halfUp2).amount).toBe('-10.01');
    expect(negative.multiplyBy('1', floor2).amount).toBe('-10.01');
    expect(negative.multiplyBy('1', ceil2).amount).toBe('-10');
    expect(negative.multiplyBy('1', down2).amount).toBe('-10');
  });

  it('multiplies 0.1 by 3 exactly', () => {
    expect(new Money('0.1', 'CUP').multiplyBy('3', halfUp2).amount).toBe('0.3');
  });

  it('divides by a scalar and rounds with the mode the caller chose', () => {
    expect(new Money('10.00', 'CUP').divideBy('3', halfUp2).amount).toBe('3.33');
    expect(new Money('10.00', 'CUP').divideBy('3', { scale: 4, mode: 'half-up' }).amount).toBe(
      '3.3333',
    );
    expect(new Money('10.00', 'CUP').divideBy('4', halfUp2).amount).toBe('2.5');
    expect(new Money('0.05', 'CUP').divideBy('2', halfUp2).amount).toBe('0.03');
    expect(new Money('0.05', 'CUP').divideBy('2', halfEven2).amount).toBe('0.02');
  });

  it('refuses to divide by zero', () => {
    expect(() => new Money('10.00', 'CUP').divideBy('0', halfUp2)).toThrow(
      MoneyDivisionByZeroError,
    );
  });

  it('rejects a number as the scalar', () => {
    expect(() => new Money('10.00', 'CUP').multiplyBy(3 as unknown as string, halfUp2)).toThrow(
      InvalidMoneyInputError,
    );
    expect(() => new Money('10.00', 'CUP').divideBy(3 as unknown as string, halfUp2)).toThrow(
      InvalidMoneyInputError,
    );
  });

  it('rounds an existing amount with an explicit rule', () => {
    expect(new Money('10.005', 'CUP').round(halfUp2).amount).toBe('10.01');
    expect(new Money('10.005', 'CUP').round(halfEven2).amount).toBe('10');
    expect(new Money('10.004', 'CUP').round(halfUp2).amount).toBe('10');
  });
});

describe('Money: comparison and equality', () => {
  it('compares by value, not by the number of written decimals', () => {
    const ten = new Money('10.00', 'CUP');
    const alsoTen = new Money('10', 'CUP');

    expect(ten.compare(alsoTen)).toBe(0);
    expect(ten.equals(alsoTen)).toBe(true);
    expect(new Money('9.99', 'CUP').compare(ten)).toBe(-1);
    expect(new Money('10.01', 'CUP').compare(ten)).toBe(1);
  });

  it('refuses to order money of different currencies but reports inequality', () => {
    const cup = new Money('10.00', 'CUP');
    const usd = new Money('10.00', 'USD');

    expect(() => cup.compare(usd)).toThrow(CurrencyMismatchError);
    expect(cup.equals(usd)).toBe(false);
  });

  it('reports sign', () => {
    expect(new Money('0.00', 'CUP').isZero()).toBe(true);
    expect(new Money('0.01', 'CUP').isPositive()).toBe(true);
    expect(new Money('-0.01', 'CUP').isNegative()).toBe(true);
  });
});

describe('Money: persistence shape and JSON', () => {
  it('serialises to the numeric-string plus currency shape a numeric column stores', () => {
    expect(new Money('1234567890123456.12345678', 'CUP').toRecord()).toEqual({
      amount: '1234567890123456.12345678',
      currency: 'CUP',
    });
  });

  it('round-trips through the persistence shape without losing a digit', () => {
    const money = new Money('1234567890123456.12345678', 'USD');
    const restored = Money.fromRecord(money.toRecord());

    expect(restored.equals(money)).toBe(true);
    expect(restored.amount).toBe(money.amount);
    expect(restored.currency).toBe('USD');
  });

  it('serialises to JSON as the same shape', () => {
    expect(JSON.stringify(new Money('-0.05', 'USD'))).toBe('{"amount":"-0.05","currency":"USD"}');
    expect(JSON.parse(JSON.stringify(new Money('7.25', 'MLC')))).toEqual({
      amount: '7.25',
      currency: 'MLC',
    });
  });

  it('validates the persistence shape on the way back', () => {
    expect(() => Money.fromRecord({ amount: 'abc', currency: 'CUP' })).toThrow(
      InvalidMoneyInputError,
    );
    expect(() => Money.fromRecord({ amount: '1.00', currency: 'XYZ' })).toThrow(
      UnsupportedCurrencyError,
    );
  });
});

describe('Money: allocation', () => {
  it('splits an amount leaving no minor unit behind', () => {
    const parts = new Money('10.00', 'CUP').allocate(3, 2);

    expect(parts.map((part) => part.amount)).toEqual(['3.34', '3.33', '3.33']);
    expect(parts.reduce((total, part) => total.add(part), Money.zero('CUP')).amount).toBe('10');
  });

  it('splits the smallest unit it can', () => {
    expect(new Money('0.05', 'CUP').allocate(2, 2).map((part) => part.amount)).toEqual([
      '0.03',
      '0.02',
    ]);
  });

  it('splits evenly when the amount divides exactly', () => {
    expect(new Money('100.00', 'CUP').allocate(4, 2).map((part) => part.amount)).toEqual([
      '25',
      '25',
      '25',
      '25',
    ]);
  });

  it('keeps the sign and the total for a negative amount', () => {
    const parts = new Money('-10.00', 'CUP').allocate(3, 2);

    expect(parts.map((part) => part.amount)).toEqual(['-3.34', '-3.33', '-3.33']);
    expect(parts.reduce((total, part) => total.add(part), Money.zero('CUP')).amount).toBe('-10');
  });

  it('refuses to allocate an amount that does not fit the requested scale', () => {
    expect(() => new Money('10.005', 'CUP').allocate(3, 2)).toThrow(InvalidAllocationError);
  });

  it('refuses an impossible number of parts or an invalid scale', () => {
    expect(() => new Money('10.00', 'CUP').allocate(0, 2)).toThrow(InvalidAllocationError);
    expect(() => new Money('10.00', 'CUP').allocate(1.5, 2)).toThrow(InvalidAllocationError);
    expect(() => new Money('10.00', 'CUP').allocate(3, 9)).toThrow(InvalidAllocationError);
  });
});
