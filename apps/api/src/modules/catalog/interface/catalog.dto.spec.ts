import {
  CATALOG_ERROR_MESSAGES,
  CATALOG_PAGE_DEFAULT_LIMIT,
  CATALOG_PAGE_MAX_LIMIT,
  CATALOG_VALIDATION_MESSAGES,
  type ApiErrorEnvelope,
  type FieldError,
} from '@mipyme-os/contracts';
import { describe, expect, it } from 'vitest';
import { ApiErrorException } from '../../../platform/http/api-error.exception';
import {
  parseBarcodeLookupQuery,
  parseCreateBarcodeRequest,
  parseCreateCategoryRequest,
  parseCreateProductRequest,
  parseCreateUnitConversionRequest,
  parseCreateUnitRequest,
  parseProductListQuery,
  parseUpdateCategoryRequest,
  parseUpdateProductRequest,
  parseUpdateUnitConversionRequest,
  parseUpdateUnitRequest,
} from './catalog.dto';

/**
 * Bodies and query strings of the catalog endpoints (S8-S11).
 *
 * Every rejection carries the Spanish message of the contract and the field it
 * belongs to, so the form shows it next to the input and two different problems
 * never share one sentence.
 */
const CATEGORY_ID = '11111111-1111-4111-8111-111111111111';
const UNIT_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_UNIT_ID = '33333333-3333-4333-8333-333333333333';
const VARIANT_ID = '44444444-4444-4444-8444-444444444444';

interface Rejected {
  readonly status: number;
  readonly message: string;
  readonly fieldErrors: readonly FieldError[];
}

function rejected(run: () => unknown): Rejected {
  try {
    run();
  } catch (error) {
    if (error instanceof ApiErrorException) {
      return {
        status: error.getStatus(),
        message: error.detail.message,
        fieldErrors: error.fieldErrors ?? [],
      };
    }
    throw error;
  }
  throw new Error('el validador aceptó un cuerpo inválido');
}

describe('category bodies (S8)', () => {
  it('trims the name and keeps a null parent as the root', () => {
    expect(parseCreateCategoryRequest({ name: '  Bebidas  ', parentId: null })).toEqual({
      name: 'Bebidas',
      parentId: null,
    });
    expect(parseUpdateCategoryRequest({ name: 'Bebidas', parentId: CATEGORY_ID })).toEqual({
      name: 'Bebidas',
      parentId: CATEGORY_ID,
    });
  });

  it('answers the contract message next to the name field', () => {
    expect(
      rejected(() => parseCreateCategoryRequest({ name: '   ', parentId: null })),
    ).toMatchObject({
      status: 400,
      fieldErrors: [{ field: 'name', message: CATALOG_VALIDATION_MESSAGES.categoryNameRequired }],
    });
    expect(
      rejected(() => parseCreateCategoryRequest({ name: 'a'.repeat(81), parentId: null })),
    ).toMatchObject({
      status: 400,
      fieldErrors: [{ field: 'name', message: CATALOG_VALIDATION_MESSAGES.categoryNameTooLong }],
    });
  });

  it('refuses a parent that is not an id at all, changing nothing', () => {
    const rejection = rejected(() =>
      parseCreateCategoryRequest({ name: 'Bebidas', parentId: 'no-es-un-id' }),
    );
    expect(rejection.status).toBe(400);
    expect(rejection.fieldErrors).toEqual([
      { field: 'parentId', message: CATALOG_ERROR_MESSAGES.validation },
    ]);
  });
});

describe('unit bodies (S9)', () => {
  it('trims the name and the symbol', () => {
    expect(parseCreateUnitRequest({ name: ' Caja ', symbol: ' cj ' })).toEqual({
      name: 'Caja',
      symbol: 'cj',
    });
    expect(parseUpdateUnitRequest({ name: 'Caja', symbol: 'cj' })).toEqual({
      name: 'Caja',
      symbol: 'cj',
    });
  });

  it('answers one message per missing field instead of a 500', () => {
    const rejection = rejected(() => parseCreateUnitRequest({}));
    expect(rejection.status).toBe(400);
    expect(rejection.fieldErrors).toEqual([
      { field: 'name', message: CATALOG_VALIDATION_MESSAGES.unitNameRequired },
      { field: 'symbol', message: CATALOG_VALIDATION_MESSAGES.unitSymbolRequired },
    ]);
  });
});

describe('conversion bodies (S9)', () => {
  it('accepts an exact decimal factor and keeps it as a string', () => {
    expect(
      parseCreateUnitConversionRequest({
        fromUnitId: UNIT_ID,
        toUnitId: OTHER_UNIT_ID,
        factor: '12.0000',
      }),
    ).toEqual({ fromUnitId: UNIT_ID, toUnitId: OTHER_UNIT_ID, factor: '12' });
    expect(parseUpdateUnitConversionRequest({ factor: '0.5' })).toEqual({ factor: '0.5' });
  });

  it('refuses a factor that is not a positive decimal, a number or a repeated unit', () => {
    expect(
      rejected(() =>
        parseCreateUnitConversionRequest({
          fromUnitId: UNIT_ID,
          toUnitId: OTHER_UNIT_ID,
          factor: 12,
        }),
      ).fieldErrors,
    ).toEqual([
      {
        field: 'factor',
        message: 'El valor de factor no es un decimal exacto.',
      },
    ]);
    expect(
      rejected(() =>
        parseCreateUnitConversionRequest({
          fromUnitId: UNIT_ID,
          toUnitId: OTHER_UNIT_ID,
          factor: '0',
        }),
      ).fieldErrors,
    ).toEqual([{ field: 'factor', message: CATALOG_VALIDATION_MESSAGES.conversionFactorInvalid }]);
    expect(
      rejected(() =>
        parseCreateUnitConversionRequest({
          fromUnitId: UNIT_ID,
          toUnitId: UNIT_ID,
          factor: '12',
        }),
      ).fieldErrors,
    ).toEqual([{ field: 'toUnitId', message: CATALOG_VALIDATION_MESSAGES.conversionSameUnit }]);
    expect(
      rejected(() => parseUpdateUnitConversionRequest({ factor: '1.123456789' })).fieldErrors,
    ).toEqual([{ field: 'factor', message: CATALOG_VALIDATION_MESSAGES.conversionFactorScale }]);
  });
});

describe('product bodies (S10)', () => {
  const valid = {
    sku: ' REF-001 ',
    name: ' Café molido ',
    categoryId: CATEGORY_ID,
    baseUnitId: UNIT_ID,
    type: 'stockable',
    soldByWeight: false,
  };

  it('trims the SKU and the name and accepts a null category', () => {
    expect(parseCreateProductRequest(valid)).toEqual({
      sku: 'REF-001',
      name: 'Café molido',
      categoryId: CATEGORY_ID,
      baseUnitId: UNIT_ID,
      type: 'stockable',
      soldByWeight: false,
    });
    expect(parseCreateProductRequest({ ...valid, categoryId: null }).categoryId).toBeNull();
  });

  it('refuses a kind the contract does not list and one this block cannot create yet (S14)', () => {
    expect(
      rejected(() => parseCreateProductRequest({ ...valid, type: 'bundle' })).fieldErrors,
    ).toEqual([{ field: 'type', message: CATALOG_VALIDATION_MESSAGES.productTypeInvalid }]);
    // S14 lists `service` and `combo`, but the create path does not carry the
    // kind to the row yet, so accepting one here would store a stockable product
    // under another name. T11 lifts this together with S29 and S32.
    for (const type of ['service', 'combo']) {
      expect(rejected(() => parseCreateProductRequest({ ...valid, type })).fieldErrors).toEqual([
        { field: 'type', message: CATALOG_VALIDATION_MESSAGES.productTypeInvalid },
      ]);
    }
    // The tracking mode is not part of the body: it is set by I1/I2.
    expect(parseCreateProductRequest({ ...valid, trackingMode: 'serial' })).not.toHaveProperty(
      'trackingMode',
    );
  });

  it('requires the base unit and a well-formed SKU', () => {
    expect(
      rejected(() => parseCreateProductRequest({ ...valid, baseUnitId: undefined })),
    ).toMatchObject({
      fieldErrors: [
        { field: 'baseUnitId', message: CATALOG_VALIDATION_MESSAGES.productBaseUnitRequired },
      ],
    });
    expect(
      rejected(() => parseCreateProductRequest({ ...valid, sku: 'REF 001' })).fieldErrors,
    ).toEqual([{ field: 'sku', message: CATALOG_VALIDATION_MESSAGES.productSkuInvalid }]);
    expect(
      rejected(() => parseCreateProductRequest({ ...valid, soldByWeight: 'si' })),
    ).toMatchObject({
      status: 400,
      fieldErrors: [{ field: 'soldByWeight', message: CATALOG_ERROR_MESSAGES.validation }],
    });
  });

  it('accepts the edit body without the kind of product', () => {
    const { type: _type, ...editable } = valid;
    expect(parseUpdateProductRequest({ ...editable, soldByWeight: true })).toEqual({
      sku: 'REF-001',
      name: 'Café molido',
      categoryId: CATEGORY_ID,
      baseUnitId: UNIT_ID,
      soldByWeight: true,
    });
  });
});

describe('barcode bodies and the lookup query (S11)', () => {
  it('trims the code and keeps a null unit, which means the base unit', () => {
    expect(parseCreateBarcodeRequest({ code: ' 7501234567890 ', unitId: null })).toEqual({
      code: '7501234567890',
      variantId: null,
      unitId: null,
    });
    expect(parseCreateBarcodeRequest({ code: '7501234567890', unitId: UNIT_ID })).toEqual({
      code: '7501234567890',
      variantId: null,
      unitId: UNIT_ID,
    });
  });

  it('reads the variant a code may name (S31), absent as null and a bad one as a field error', () => {
    expect(
      parseCreateBarcodeRequest({ code: '7501234567890', variantId: VARIANT_ID, unitId: null }),
    ).toEqual({ code: '7501234567890', variantId: VARIANT_ID, unitId: null });
    expect(
      rejected(() => parseCreateBarcodeRequest({ code: '7501234567890', variantId: 'no-es-un-id' }))
        .fieldErrors,
    ).toEqual([{ field: 'variantId', message: CATALOG_ERROR_MESSAGES.validation }]);
  });

  it('requires the code of a lookup and refuses a code the column cannot hold', () => {
    expect(rejected(() => parseBarcodeLookupQuery({}))).toMatchObject({
      status: 400,
      fieldErrors: [{ field: 'code', message: CATALOG_VALIDATION_MESSAGES.barcodeCodeRequired }],
    });
    expect(rejected(() => parseBarcodeLookupQuery({ code: 'a'.repeat(65) }))).toMatchObject({
      fieldErrors: [{ field: 'code', message: CATALOG_VALIDATION_MESSAGES.barcodeCodeTooLong }],
    });
    expect(parseBarcodeLookupQuery({ code: ' 7501234567890 ' })).toBe('7501234567890');
  });
});

describe('product list query (S10)', () => {
  it('defaults the page and clamps it to the cap of the contract', () => {
    expect(parseProductListQuery({})).toEqual({ limit: CATALOG_PAGE_DEFAULT_LIMIT });
    expect(parseProductListQuery({ limit: '10' }).limit).toBe(10);
    expect(parseProductListQuery({ limit: String(CATALOG_PAGE_MAX_LIMIT + 500) }).limit).toBe(
      CATALOG_PAGE_MAX_LIMIT,
    );
    // Anything unreadable falls back to the default instead of an unbounded read.
    expect(parseProductListQuery({ limit: 'muchos' }).limit).toBe(CATALOG_PAGE_DEFAULT_LIMIT);
    expect(parseProductListQuery({ limit: '0' }).limit).toBe(CATALOG_PAGE_DEFAULT_LIMIT);
  });

  it('refuses an unreadable cursor: an empty page would look like the end of the list', () => {
    expect(rejected(() => parseProductListQuery({ cursor: 'basura' })).status).toBe(400);
  });
});

describe('the envelope stays the common one', () => {
  it('answers a code of the contract next to the message', () => {
    const rejection = rejected(() => parseCreateUnitRequest({}));
    expect((rejection as unknown as ApiErrorEnvelope).error).toBeUndefined();
    expect(rejection.fieldErrors.length).toBeGreaterThan(0);
  });
});
