import type {
  InventorySettingsSummary,
  KardexEntry,
  StockBalanceSummary,
  StockDocumentCostSummary,
  StockDocumentDetail,
  StockDocumentLineSummary,
  StockDocumentSummary,
  StockLayerSummary,
  WarehouseSummary,
} from '@mipyme-os/contracts';
import type { Warehouse } from './ports/warehouse.repository';
import type { StockBalance } from './ports/stock-balance.repository';
import type { StockLayerRow } from './ports/stock-layer.repository';
import type { KardexRow } from './ports/kardex.repository';
import type { InventorySettings } from './ports/inventory-settings.repository';
import type {
  StockDocumentCostRow,
  StockDocumentDetailRow,
  StockDocumentRow,
} from './ports/inventory-document.repository';
import { parseInventoryDecimal } from '../domain/inventory-values';

/**
 * Rows in the shape of the contract (S17-S21).
 *
 * One function per summary, so no controller assembles a DTO by hand and the
 * business id — which every stored row carries — never reaches an answer: it belongs
 * to the session and the client already knows its own business (S7).
 *
 * A decimal leaves the API as the **plain** exact string: `numeric(18,4)` pads the
 * column to `5.0000` and `numeric(24,8)` to `19.99000000`, so the answer strips the
 * padding without rounding a single digit (`parseInventoryDecimal` is the same parser
 * the bodies use, and it never turns the string into a `number`).
 */
export function toWarehouseSummary(warehouse: Warehouse): WarehouseSummary {
  return {
    id: warehouse.id,
    branchId: warehouse.branchId,
    name: warehouse.name,
    isDefault: warehouse.isDefault,
    isActive: warehouse.isActive,
  };
}

export function toStockBalanceSummary(balance: StockBalance): StockBalanceSummary {
  return {
    warehouseId: balance.warehouseId,
    productId: balance.productId,
    variantId: balance.variantId,
    quantity: parseInventoryDecimal(balance.quantity, 'quantity'),
    updatedAt: balance.updatedAt.toISOString(),
  };
}

export function toStockLayerSummary(layer: StockLayerRow): StockLayerSummary {
  return {
    id: layer.id,
    warehouseId: layer.warehouseId,
    productId: layer.productId,
    variantId: layer.variantId,
    receivedAt: layer.receivedAt.toISOString(),
    documentId: layer.documentId,
    quantityReceived: parseInventoryDecimal(layer.quantityReceived, 'quantity'),
    quantityRemaining: parseInventoryDecimal(layer.quantityRemaining, 'quantity'),
    unitCost: parseInventoryDecimal(layer.unitCost, 'unitCost'),
    currency: layer.currency,
  };
}

/**
 * One kardex row (S18, S19). The signed quantity keeps its sign — the direction of
 * the movement — and the cost belongs to the layer the row used, never to a sum of
 * currencies.
 */
export function toKardexEntry(row: KardexRow): KardexEntry {
  return {
    id: row.id,
    warehouseId: row.warehouseId,
    productId: row.productId,
    variantId: row.variantId,
    documentId: row.documentId,
    documentType: row.documentType as KardexEntry['documentType'],
    lineNumber: row.lineNumber,
    quantity: parseInventoryDecimal(row.quantity, 'quantity'),
    unitCost: parseInventoryDecimal(row.unitCost, 'unitCost'),
    currency: row.currency,
    layerId: row.layerId,
    uncovered: row.uncovered,
    actorUserId: row.actorUserId,
    occurredAt: row.occurredAt.toISOString(),
  };
}

export function toStockDocumentSummary(document: StockDocumentRow): StockDocumentSummary {
  return {
    id: document.id,
    type: document.type,
    number: document.number,
    warehouseId: document.warehouseId,
    reason: document.reason,
    actorUserId: document.actorUserId,
    occurredAt: document.occurredAt.toISOString(),
    status: document.status as StockDocumentSummary['status'],
    reversesDocumentId: document.reversesDocumentId,
    lineCount: document.lineCount,
  };
}

function toStockDocumentLine(
  line: StockDocumentDetailRow['lines'][number],
): StockDocumentLineSummary {
  return {
    lineNumber: line.lineNumber,
    productId: line.productId,
    variantId: line.variantId,
    quantity: parseInventoryDecimal(line.quantity, 'quantity'),
    unitCost: line.unitCost === null ? null : parseInventoryDecimal(line.unitCost, 'unitCost'),
    currency: line.currency,
  };
}

/** One document with its lines, in line order (S21). */
export function toStockDocumentDetail(detail: StockDocumentDetailRow): StockDocumentDetail {
  return {
    ...toStockDocumentSummary(detail.document),
    lines: detail.lines.map(toStockDocumentLine),
    costs: detail.costs.map(toStockDocumentCost),
  };
}

/**
 * One cost total of a document (S19): the exact string without the padding of the
 * column, and one entry per currency, because two currencies are never added.
 */
export function toStockDocumentCost(cost: StockDocumentCostRow): StockDocumentCostSummary {
  return { currency: cost.currency, amount: plainDecimal(cost.amount) };
}

/**
 * `numeric` padding, removed without rounding a digit and without the magnitude
 * bounds of a stored column: a total is a sum of stored costs and quantities, so it
 * may hold more digits than one of them, and it must still leave as `12.5` instead
 * of `12.5000000000000000`. The sum is never negative (`abs(quantity)`), so nothing
 * else can appear in front of the first digit.
 */
function plainDecimal(value: string): string {
  if (!value.includes('.')) {
    return value;
  }
  const trimmed = value.replace(/0+$/u, '').replace(/\.$/u, '');
  return trimmed === '' ? '0' : trimmed;
}

export function toInventorySettingsSummary(
  settings: InventorySettings | undefined,
): InventorySettingsSummary {
  // S23: a business that never changed the setting reads the default `false`.
  return { allowNegativeStock: settings?.allowNegativeStock ?? false };
}
