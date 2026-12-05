import { describe, expect, it } from 'vitest';
import { INVENTORY_ERROR_MESSAGES, INVENTORY_VALIDATION_MESSAGES } from '@mipyme-os/contracts';
import {
  CostNotAllowedError,
  DuplicateDocumentLineError,
  EmptyDocumentError,
  InventoryValidationError,
  MissingUnitCostError,
  ProductNotStockableError,
  VariantForeignError,
  VariantNotAllowedError,
  VariantRequiredError,
} from './inventory-errors';
import {
  assertDocumentLines,
  assertUnitCostAndCurrency,
  documentSign,
  isManualDocumentType,
  reversalSign,
  type ResolvedDocumentLine,
  type StockLineInput,
  type StockableProductFacts,
} from './document';

/**
 * Rules of a stock document (S18, S19, S21).
 *
 * Everything here is a pure function over the line the request sent and the
 * catalog facts it resolved: no framework, no database, no clock. The facts are
 * passed in as plain data — the inventory domain never imports the catalog module
 * — so a test can state a product's kind, weight and variants directly.
 */

/** A stockable product sold by weight, with two variants. */
const WEIGHT_VARIANT_FACTS: StockableProductFacts = {
  productId: 'p1',
  type: 'stockable',
  soldByWeight: true,
  variantIds: ['v1', 'v2'],
};

/** A stockable product counted in whole units, without variants. */
const PLAIN_FACTS: StockableProductFacts = {
  productId: 'p2',
  type: 'stockable',
  soldByWeight: false,
  variantIds: [],
};

function resolvedLine(
  overrides: Partial<StockLineInput> = {},
  facts: StockableProductFacts = WEIGHT_VARIANT_FACTS,
): ResolvedDocumentLine {
  return {
    line: {
      productId: 'p1',
      variantId: 'v1',
      quantity: '1',
      unitCost: '10',
      currency: 'CUP',
      ...overrides,
    },
    facts,
  };
}

describe('the sign of a document (S21)', () => {
  it('adds stock for a receipt and an entrance adjustment, and removes it otherwise', () => {
    // S21: every request sends positive quantities; the type decides the sign.
    expect(documentSign('receipt')).toBe(1);
    expect(documentSign('adjustment_in')).toBe(1);
    expect(documentSign('adjustment_out')).toBe(-1);
    expect(documentSign('issue')).toBe(-1);
  });

  it('gives a reversal the opposite sign of the document it reverses (S21)', () => {
    expect(reversalSign('receipt')).toBe(-1);
    expect(reversalSign('adjustment_in')).toBe(-1);
    expect(reversalSign('adjustment_out')).toBe(1);
    expect(reversalSign('issue')).toBe(1);
  });
});

describe('the type a request body may name (S21)', () => {
  it('accepts the four manual types and refuses a reversal', () => {
    for (const type of ['receipt', 'adjustment_in', 'adjustment_out', 'issue']) {
      expect(isManualDocumentType(type), type).toBe(true);
    }
    // A reversal is created by its own endpoint, so a body cannot name it.
    expect(isManualDocumentType('reversal')).toBe(false);
    expect(isManualDocumentType('transfer')).toBe(false);
    expect(isManualDocumentType(undefined)).toBe(false);
  });
});

describe('the lines of a document (S18, S21)', () => {
  it('refuses a document without lines', () => {
    expect(() => assertDocumentLines('receipt', [])).toThrow(EmptyDocumentError);
    expect(() => assertDocumentLines('receipt', [])).toThrow(
      INVENTORY_ERROR_MESSAGES.emptyDocument,
    );
  });

  it('refuses the same product and variant twice instead of merging them (S21)', () => {
    // Decision of S21: the duplicate is a 400, not a silent merge, so a person
    // who typed the line twice sees it instead of a quantity they did not write.
    expect(() => assertDocumentLines('receipt', [resolvedLine(), resolvedLine()])).toThrow(
      DuplicateDocumentLineError,
    );
    expect(() => assertDocumentLines('receipt', [resolvedLine(), resolvedLine()])).toThrow(
      INVENTORY_ERROR_MESSAGES.duplicateDocumentLine,
    );
    // The same product with another variant is a different stock key.
    expect(() =>
      assertDocumentLines('receipt', [resolvedLine(), resolvedLine({ variantId: 'v2' })]),
    ).not.toThrow();
  });

  it('keeps only stockable products, and a variant exactly when the product has one (S18)', () => {
    for (const type of ['service', 'combo'] as const) {
      expect(() =>
        assertDocumentLines('receipt', [
          resolvedLine({ productId: 'p2', variantId: null }, { ...PLAIN_FACTS, type }),
        ]),
      ).toThrow(ProductNotStockableError);
    }
    // A product with variants needs one…
    expect(() => assertDocumentLines('receipt', [resolvedLine({ variantId: null })])).toThrow(
      VariantRequiredError,
    );
    // …and a product without variants refuses one.
    expect(() =>
      assertDocumentLines('receipt', [
        resolvedLine({ productId: 'p2', variantId: 'v1' }, PLAIN_FACTS),
      ]),
    ).toThrow(VariantNotAllowedError);
    // The variant must belong to the product it names.
    expect(() => assertDocumentLines('receipt', [resolvedLine({ variantId: 'v3' })])).toThrow(
      VariantForeignError,
    );
  });

  it('refuses a line whose catalog facts belong to another product (wiring error)', () => {
    // The use case resolves the facts of the product the line names; a mismatch is
    // a bug in the caller and not a body a person sent, so it has no contract code.
    expect(() => assertDocumentLines('receipt', [resolvedLine({ productId: 'p9' })])).toThrow(
      /nombra el producto p9/,
    );
  });

  it('returns the lines normalized, with the plain decimal the column stores (S6)', () => {
    const lines = assertDocumentLines('receipt', [
      resolvedLine({ quantity: ' 2.5000 ', unitCost: '019.9900' }),
    ]);

    expect(lines).toEqual([
      {
        productId: 'p1',
        variantId: 'v1',
        quantity: '2.5',
        unitCost: '19.99',
        currency: 'CUP',
      },
    ]);
  });
});

describe('the quantity of a line (S18, S21)', () => {
  it('refuses zero and a negative quantity', () => {
    for (const quantity of ['0', '0.0000', '-1', '-0.5']) {
      expect(() => assertDocumentLines('receipt', [resolvedLine({ quantity })]), quantity).toThrow(
        INVENTORY_ERROR_MESSAGES.quantityNotPositive,
      );
    }
  });

  it('refuses a decimal quantity for a product that is not sold by weight', () => {
    expect(() =>
      assertDocumentLines('receipt', [
        resolvedLine({ productId: 'p2', variantId: null, quantity: '1.5' }, PLAIN_FACTS),
      ]),
    ).toThrow(INVENTORY_ERROR_MESSAGES.invalidQuantity);
    // The same product accepts a whole quantity written with zeros.
    expect(() =>
      assertDocumentLines('receipt', [
        resolvedLine({ productId: 'p2', variantId: null, quantity: '2.0000' }, PLAIN_FACTS),
      ]),
    ).not.toThrow();
  });

  it('refuses more than four decimal places and a number instead of a decimal string', () => {
    expect(() => assertDocumentLines('receipt', [resolvedLine({ quantity: '1.00001' })])).toThrow(
      INVENTORY_VALIDATION_MESSAGES.quantityScale,
    );
    // A `number` already lost its exactness upstream, so it is refused (S6).
    expect(() =>
      assertDocumentLines('receipt', [resolvedLine({ quantity: 2 as unknown as string })]),
    ).toThrow(INVENTORY_VALIDATION_MESSAGES.quantityInvalid);
  });
});

describe('the cost of a line (S19, S21)', () => {
  it('needs a unit cost and a currency on a receipt', () => {
    expect(() => assertDocumentLines('receipt', [resolvedLine({ unitCost: null })])).toThrow(
      MissingUnitCostError,
    );
    expect(() => assertDocumentLines('receipt', [resolvedLine({ currency: null })])).toThrow(
      MissingUnitCostError,
    );
    expect(() =>
      assertDocumentLines('receipt', [resolvedLine({ unitCost: undefined, currency: undefined })]),
    ).toThrow(INVENTORY_ERROR_MESSAGES.missingUnitCost);
  });

  it('refuses a cost on an exit, because the layers decide it (S19)', () => {
    for (const type of ['issue', 'adjustment_out'] as const) {
      expect(() => assertDocumentLines(type, [resolvedLine({ unitCost: '10' })]), type).toThrow(
        CostNotAllowedError,
      );
    }
  });

  it('needs the cost pair on an entrance adjustment too, because every entry adds a layer', () => {
    // Decision of I1/T17: the kardex row of an entry always names the layer it
    // added, so an entrance adjustment is valued like a receipt and cannot arrive
    // without a cost.
    expect(() =>
      assertDocumentLines('adjustment_in', [resolvedLine({ unitCost: null, currency: null })]),
    ).toThrow(MissingUnitCostError);
    expect(() =>
      assertDocumentLines('adjustment_in', [resolvedLine({ unitCost: null, currency: null })]),
    ).toThrow(INVENTORY_ERROR_MESSAGES.missingUnitCost);
    expect(() =>
      assertDocumentLines('adjustment_in', [resolvedLine({ unitCost: '12.5', currency: 'USD' })]),
    ).not.toThrow();
    // Half of the pair is a body that cannot become a layer.
    expect(() =>
      assertDocumentLines('adjustment_in', [resolvedLine({ unitCost: '12.5', currency: null })]),
    ).toThrow(MissingUnitCostError);
  });

  it('refuses a cost that is not an exact decimal or a currency of the kernel set (S19)', () => {
    expect(() => assertUnitCostAndCurrency('-1', 'CUP')).toThrow(
      INVENTORY_ERROR_MESSAGES.invalidUnitCost,
    );
    expect(() => assertUnitCostAndCurrency('1.123456789', 'CUP')).toThrow(
      INVENTORY_VALIDATION_MESSAGES.unitCostScale,
    );
    expect(() => assertUnitCostAndCurrency('abc', 'CUP')).toThrow(
      INVENTORY_VALIDATION_MESSAGES.unitCostInvalid,
    );
    expect(() => assertUnitCostAndCurrency('1', 'XXX')).toThrow(
      INVENTORY_ERROR_MESSAGES.invalidCurrency,
    );
    // Zero is a valid cost: a donated or unknown-cost receipt is still a receipt.
    expect(assertUnitCostAndCurrency('0', 'CUP')).toEqual({ unitCost: '0', currency: 'CUP' });
  });

  it('reports the field of a rejected body, so the form can show it next to the box', () => {
    try {
      assertDocumentLines('receipt', [resolvedLine({ quantity: 'una caja' })]);
      throw new Error('la cantidad no decimal tenía que ser rechazada');
    } catch (error) {
      expect(error).toBeInstanceOf(InventoryValidationError);
      expect((error as InventoryValidationError).field).toBe('quantity');
    }
  });
});
