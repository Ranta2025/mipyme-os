import {
  INVENTORY_VALIDATION_MESSAGES,
  type CatalogProductType,
  type InventoryManualDocumentType,
} from '@mipyme-os/contracts';
import Decimal from 'decimal.js';
import {
  CostNotAllowedError,
  DuplicateDocumentLineError,
  EmptyDocumentError,
  MissingUnitCostError,
  ProductNotStockableError,
  VariantForeignError,
  VariantNotAllowedError,
  VariantRequiredError,
} from './inventory-errors';
import {
  assertCostCurrency,
  assertRequiredId,
  assertStockQuantity,
  assertUnitCost,
} from './inventory-values';

/**
 * Rules of a stock document (S18, S19, S21).
 *
 * The domain states them as pure functions over the line the request sent and the
 * facts of the product it resolved. The facts arrive as plain data — the kind, the
 * weight rule and the variant ids — because the inventory module reaches the
 * catalog only through its `index.ts` and the domain imports neither: a use case
 * resolves them and passes them in.
 *
 * The rules themselves:
 *
 * 1. **the type decides the sign** (S21). Every request sends positive quantities;
 *    a `receipt` and an `adjustment_in` add stock, an `adjustment_out` and an
 *    `issue` remove it, and a `reversal` takes the opposite sign of the document it
 *    reverses.
 * 2. **a document needs lines, and each stock key appears once** (S21). The same
 *    product and variant twice is refused instead of merged: a person who typed the
 *    line twice sees the duplicate instead of a quantity they did not write.
 * 3. **only a stockable product holds stock**, with a variant exactly when the
 *    product has variants and one that belongs to it (S18).
 * 4. **a receipt and an entrance adjustment carry a unit cost and a currency**,
 *    and an exit carries none: what an exit costs is what the layers it consumed
 *    cost (S19, S21). The database ties every non-uncovered kardex row to its
 *    layer, so an entry without a cost could not be posted at all.
 */

/** `+1` adds stock, `-1` removes it (S21). */
export type InventoryDocumentSign = 1 | -1;
const DOCUMENT_SIGNS: Readonly<Record<InventoryManualDocumentType, InventoryDocumentSign>> = {
  receipt: 1,
  adjustment_in: 1,
  adjustment_out: -1,
  issue: -1,
};

/** The sign the type of document gives to the quantities of its lines (S21). */
export function documentSign(type: InventoryManualDocumentType): InventoryDocumentSign {
  return DOCUMENT_SIGNS[type];
}

/** Precision of decision 0001: 40 significant digits, never exponential notation. */
const DECIMAL = Decimal.clone({ precision: 40, toExpPos: 1e9, toExpNeg: -1e9 });

/**
 * A quantity with the sign the document gives it (S21): a request always sends
 * positive quantities and the type of the document decides the direction.
 */
export function signedQuantity(sign: InventoryDocumentSign, quantity: string): string {
  const value = new DECIMAL(quantity);
  return (sign === 1 ? value : value.neg()).toString();
}

/**
 * The sign of the document that reverses one of `reversedType` (S21): a reversal
 * undoes exactly what the original did, so it takes the opposite sign.
 */
export function reversalSign(reversedType: InventoryManualDocumentType): InventoryDocumentSign {
  return DOCUMENT_SIGNS[reversedType] === 1 ? -1 : 1;
}

/**
 * What the inventory domain needs to know about a product, as plain data: the
 * catalog answers it and the use case passes it in (S18). `variantIds` is empty
 * when the product has no variants.
 */
export interface StockableProductFacts {
  readonly productId: string;
  readonly type: CatalogProductType;
  readonly soldByWeight: boolean;
  readonly variantIds: readonly string[];
}

/** One line of a request body, before it is checked (S21). */
export interface StockLineInput {
  readonly productId: string;
  readonly variantId: string | null;
  /** Exact decimal string greater than zero; a `number` is refused (S6). */
  readonly quantity: unknown;
  /** Required by a receipt, forbidden by an exit (S19, S21). */
  readonly unitCost?: unknown;
  /** Required exactly when `unitCost` is (S19). */
  readonly currency?: unknown;
}

/** One line of a document, after the rules accepted it. */
export interface StockableLine {
  readonly productId: string;
  readonly variantId: string | null;
  /** Plain exact decimal, greater than zero, at most 4 decimal places. */
  readonly quantity: string;
  /** `null` for an exit; a cost is exact decimal text, never a number (S19). */
  readonly unitCost: string | null;
  /** One of the kernel currencies, `null` exactly when `unitCost` is. */
  readonly currency: string | null;
}

/** A line of a document together with the catalog facts of its product (S18). */
export interface ResolvedDocumentLine {
  readonly line: StockLineInput;
  readonly facts: StockableProductFacts;
}

function hasCost(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

/**
 * The unit cost and the currency of one line, both or neither (S19, S21).
 *
 * @throws MissingUnitCostError when only one of the two arrives.
 * @throws InvalidCurrencyError when the currency is outside the kernel set.
 * @throws InventoryValidationError when the cost is not an exact decimal >= 0.
 */
export function assertUnitCostAndCurrency(
  unitCost: unknown,
  currency: unknown,
): { readonly unitCost: string; readonly currency: string } {
  if (!hasCost(unitCost) || !hasCost(currency)) {
    throw new MissingUnitCostError();
  }

  return {
    unitCost: assertUnitCost(unitCost),
    currency: assertCostCurrency(currency),
  };
}

/**
 * One line against the facts of its product (S18, S21): the product is stockable,
 * the variant is the right one, and the quantity follows the weight rule.
 */
export function assertStockLine(
  line: StockLineInput,
  facts: StockableProductFacts,
): { readonly productId: string; readonly variantId: string | null; readonly quantity: string } {
  const productId = assertRequiredId(
    line.productId,
    INVENTORY_VALIDATION_MESSAGES.documentLineProductRequired,
    'productId',
  );
  // The facts the use case resolved belong to the product the line names; a
  // mismatch is a wiring error, not a body a person sent, so it is not a
  // contract failure with a Spanish message next to a field.
  if (productId !== facts.productId) {
    throw new Error(
      `La línea del documento nombra el producto ${productId} pero sus datos son de ${facts.productId}.`,
    );
  }

  if (facts.type !== 'stockable') {
    throw new ProductNotStockableError();
  }

  const variantId = line.variantId ?? null;
  if (facts.variantIds.length > 0) {
    if (variantId === null) {
      throw new VariantRequiredError();
    }
    if (!facts.variantIds.includes(variantId)) {
      throw new VariantForeignError();
    }
  } else if (variantId !== null) {
    throw new VariantNotAllowedError();
  }

  return {
    productId,
    variantId,
    quantity: assertStockQuantity(line.quantity, { soldByWeight: facts.soldByWeight }),
  };
}

/** The cost rule of one line, per document type (S19, S21). */
function assertLineCost(
  type: InventoryManualDocumentType,
  line: StockLineInput,
): { readonly unitCost: string | null; readonly currency: string | null } {
  const hasUnitCost = hasCost(line.unitCost);
  const hasCurrency = hasCost(line.currency);
  const exit = type === 'issue' || type === 'adjustment_out';

  if (exit) {
    if (hasUnitCost || hasCurrency) {
      throw new CostNotAllowedError();
    }

    return { unitCost: null, currency: null };
  }

  if (!hasUnitCost && !hasCurrency) {
    // S21, decision of T17: every entry adds a FIFO layer and every kardex row of
    // an entry names the layer it added, so an `adjustment_in` is valued like a
    // receipt and cannot arrive without a cost either.
    throw new MissingUnitCostError();
  }

  return assertUnitCostAndCurrency(line.unitCost, line.currency);
}

/**
 * The lines of one posted document, checked and normalized (S18, S19, S21).
 *
 * @throws EmptyDocumentError when the document carries no line.
 * @throws DuplicateDocumentLineError when the same product and variant appears twice.
 * @throws ProductNotStockableError, VariantRequiredError, VariantNotAllowedError,
 *   VariantForeignError, InventoryValidationError, MissingUnitCostError,
 *   CostNotAllowedError, InvalidCurrencyError from the per-line rules.
 */
export function assertDocumentLines(
  type: InventoryManualDocumentType,
  lines: readonly ResolvedDocumentLine[],
): readonly StockableLine[] {
  if (lines.length === 0) {
    throw new EmptyDocumentError();
  }

  const normalized: StockableLine[] = [];
  const seen = new Set<string>();

  for (const { line, facts } of lines) {
    const stock = assertStockLine(line, facts);
    // S21: the stock key appears once per document. `null` is folded into a marker
    // so a product-level line and a variant line never collide.
    const key = `${stock.productId}|${stock.variantId ?? ''}`;
    if (seen.has(key)) {
      throw new DuplicateDocumentLineError();
    }
    seen.add(key);

    const cost = assertLineCost(type, line);
    normalized.push({ ...stock, ...cost });
  }

  return normalized;
}

/**
 * Whether a document type is one a request body may name (S21). A `reversal` is
 * created by its own endpoint, so a body that names it is refused.
 */
export function isManualDocumentType(value: unknown): value is InventoryManualDocumentType {
  return (
    value === 'receipt' ||
    value === 'adjustment_in' ||
    value === 'adjustment_out' ||
    value === 'issue'
  );
}
