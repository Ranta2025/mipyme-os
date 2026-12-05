import { describe, expect, it } from 'vitest';
import {
  API_V1_BASE_PATH,
  IDENTITY_ROLE_PERMISSIONS,
  INVENTORY_AUDIT_EVENTS,
  INVENTORY_AUDIT_TARGET_KINDS,
  INVENTORY_DOCUMENT_TYPES,
  INVENTORY_ERROR_CODES,
  INVENTORY_ERROR_MESSAGES,
  INVENTORY_MANUAL_DOCUMENT_TYPES,
  INVENTORY_MOVEMENT_KINDS,
  INVENTORY_PATHS,
  INVENTORY_VALIDATION_FIELD_BY_MESSAGE,
  INVENTORY_VALIDATION_MESSAGES,
  OUTBOX_EVENT_TYPES,
  inventoryBalancesPath,
  inventoryDocumentPath,
  inventoryKardexPath,
  inventoryLayersPath,
  inventoryWarehouseDefaultPath,
  inventoryWarehousePath,
  type CreateStockDocumentRequest,
  type InventorySettingsSummary,
  type KardexEntry,
  type StockBalanceSummary,
  type StockDocumentDetail,
  type StockLayerSummary,
  type WarehouseSummary,
} from './index.js';

/**
 * Inventory contracts of block I1 (S17-S25).
 *
 * The values here are read by the API and by the panel, so a wrong cell or a
 * wrong route is a bug in two surfaces at once. The money and quantity rule of S6
 * is checked as a shape too: a quantity and a cost are exact decimal **strings**
 * and an instant is an ISO 8601 **string**, never a `number`.
 */

describe('inventory capabilities (S24)', () => {
  it('lets every role read stock and only the three write it', () => {
    // S24: cashier reads stock and gets 403 on every write.
    expect(IDENTITY_ROLE_PERMISSIONS.owner.viewInventory).toBe(true);
    expect(IDENTITY_ROLE_PERMISSIONS.admin.viewInventory).toBe(true);
    expect(IDENTITY_ROLE_PERMISSIONS.cashier.viewInventory).toBe(true);
    expect(IDENTITY_ROLE_PERMISSIONS.warehouse.viewInventory).toBe(true);

    expect(IDENTITY_ROLE_PERMISSIONS.owner.manageInventory).toBe(true);
    expect(IDENTITY_ROLE_PERMISSIONS.admin.manageInventory).toBe(true);
    expect(IDENTITY_ROLE_PERMISSIONS.warehouse.manageInventory).toBe(true);
    expect(IDENTITY_ROLE_PERMISSIONS.cashier.manageInventory).toBe(false);
  });

  it('leaves the negative-stock setting to the owner alone (S23, S24)', () => {
    expect(IDENTITY_ROLE_PERMISSIONS.owner.manageInventorySettings).toBe(true);
    for (const role of ['admin', 'cashier', 'warehouse'] as const) {
      expect(IDENTITY_ROLE_PERMISSIONS[role].manageInventorySettings, role).toBe(false);
    }
  });
});

describe('inventory error codes and messages (S17-S24)', () => {
  it('names every refusal of block I1 with its envelope code', () => {
    expect(INVENTORY_ERROR_CODES).toEqual({
      // S17: the warehouse name is taken in the branch, ignoring case.
      duplicateWarehouseName: 'CONFLICT',
      // S17: a warehouse that still holds stock cannot be deactivated.
      warehouseHasStock: 'CONFLICT',
      // S17: the default warehouse is the one that can be used.
      inactiveWarehouseCannotBeDefault: 'CONFLICT',
      defaultWarehouseCannotBeDeactivated: 'CONFLICT',
      // S18, S20, S23: an exit beyond the available stock.
      insufficientStock: 'CONFLICT',
      // S21: a document is reversed at most once, and a reversal is never reversed.
      documentAlreadyReversed: 'CONFLICT',
      reversalOfReversal: 'CONFLICT',
      documentNotPosted: 'CONFLICT',
      // S21: an entry whose layers a later exit consumed cannot be reversed.
      reversalLayersConsumed: 'CONFLICT',
      // S18: only a stockable product holds stock, and a variant exactly when it has one.
      productNotStockable: 'VALIDATION_ERROR',
      variantRequired: 'VALIDATION_ERROR',
      variantNotAllowed: 'VALIDATION_ERROR',
      variantForeign: 'VALIDATION_ERROR',
      // S21: an empty document and a repeated line are refused.
      emptyDocument: 'VALIDATION_ERROR',
      duplicateDocumentLine: 'VALIDATION_ERROR',
      // S18, S21: quantities and costs.
      invalidQuantity: 'VALIDATION_ERROR',
      quantityNotPositive: 'VALIDATION_ERROR',
      missingUnitCost: 'VALIDATION_ERROR',
      costNotAllowed: 'VALIDATION_ERROR',
      invalidUnitCost: 'VALIDATION_ERROR',
      invalidCurrency: 'VALIDATION_ERROR',
      // S24: a capability the role does not carry is a 403, never a code of its own.
      forbidden: 'FORBIDDEN',
      // S7, S24: an id of another business answers 404 like an unknown one.
      unknownWarehouse: 'NOT_FOUND',
      unknownDocument: 'NOT_FOUND',
      unknownBranch: 'NOT_FOUND',
      unknownProduct: 'NOT_FOUND',
      unknownVariant: 'NOT_FOUND',
      // A rejected inventory body.
      validation: 'VALIDATION_ERROR',
    });
  });

  it('gives every code a Spanish message of its own', () => {
    expect(Object.keys(INVENTORY_ERROR_MESSAGES).sort()).toEqual(
      Object.keys(INVENTORY_ERROR_CODES).sort(),
    );
    const messages = Object.values(INVENTORY_ERROR_MESSAGES);
    for (const message of messages) {
      expect(message.trim()).not.toBe('');
    }
    // Two failures sharing one message could not be told apart by a person.
    expect(new Set(messages).size).toBe(messages.length);
  });

  it('spells out the refusals S17-S24 name (S17, S18, S21, S23)', () => {
    expect(INVENTORY_ERROR_MESSAGES.duplicateWarehouseName).toMatch(/almacén/i);
    expect(INVENTORY_ERROR_MESSAGES.warehouseHasStock).toMatch(/existencias/i);
    expect(INVENTORY_ERROR_MESSAGES.inactiveWarehouseCannotBeDefault).toMatch(/desactivado/i);
    expect(INVENTORY_ERROR_MESSAGES.insufficientStock).toMatch(/existencias/i);
    expect(INVENTORY_ERROR_MESSAGES.productNotStockable).toMatch(/almacenable/i);
    expect(INVENTORY_ERROR_MESSAGES.variantRequired).toMatch(/variante/i);
    expect(INVENTORY_ERROR_MESSAGES.variantNotAllowed).toMatch(/variante/i);
    expect(INVENTORY_ERROR_MESSAGES.variantForeign).toMatch(/variante/i);
    expect(INVENTORY_ERROR_MESSAGES.invalidQuantity).toMatch(/peso/i);
    expect(INVENTORY_ERROR_MESSAGES.duplicateDocumentLine).toMatch(/dos veces/i);
    expect(INVENTORY_ERROR_MESSAGES.documentAlreadyReversed).toMatch(/reversión/i);
    expect(INVENTORY_ERROR_MESSAGES.reversalOfReversal).toMatch(/reversión/i);
    expect(INVENTORY_ERROR_MESSAGES.reversalLayersConsumed).toMatch(/capas/i);
    expect(INVENTORY_ERROR_MESSAGES.missingUnitCost).toMatch(/costo/i);
    expect(INVENTORY_ERROR_MESSAGES.costNotAllowed).toMatch(/costo/i);
    expect(INVENTORY_ERROR_MESSAGES.unknownWarehouse).toMatch(/almacén/i);
    expect(INVENTORY_ERROR_MESSAGES.unknownDocument).toMatch(/documento/i);
  });

  it('keeps a field validation message for every input it names (S17, S21)', () => {
    for (const [name, message] of Object.entries(INVENTORY_VALIDATION_MESSAGES)) {
      expect(message.trim(), name).not.toBe('');
      expect(INVENTORY_VALIDATION_FIELD_BY_MESSAGE[message], name).toBeDefined();
    }
    // The refusals that belong to one input travel next to it as well.
    expect(
      INVENTORY_VALIDATION_FIELD_BY_MESSAGE[INVENTORY_ERROR_MESSAGES.duplicateWarehouseName],
    ).toBe('name');
    expect(INVENTORY_VALIDATION_FIELD_BY_MESSAGE[INVENTORY_ERROR_MESSAGES.insufficientStock]).toBe(
      'quantity',
    );
    expect(INVENTORY_VALIDATION_FIELD_BY_MESSAGE[INVENTORY_ERROR_MESSAGES.variantRequired]).toBe(
      'variantId',
    );
    expect(
      INVENTORY_VALIDATION_FIELD_BY_MESSAGE[INVENTORY_ERROR_MESSAGES.duplicateDocumentLine],
    ).toBe('lines');
    expect(INVENTORY_VALIDATION_FIELD_BY_MESSAGE[INVENTORY_ERROR_MESSAGES.invalidUnitCost]).toBe(
      'unitCost',
    );
  });
});

describe('inventory closed sets (S18, S21, S22)', () => {
  it('keeps the five document types and the four a person creates', () => {
    expect([...INVENTORY_DOCUMENT_TYPES]).toEqual([
      'receipt',
      'adjustment_in',
      'adjustment_out',
      'issue',
      'reversal',
    ]);
    // S21: a reversal is created by reversing a posted document, never by a body.
    expect([...INVENTORY_MANUAL_DOCUMENT_TYPES]).toEqual([
      'receipt',
      'adjustment_in',
      'adjustment_out',
      'issue',
    ]);
  });

  it('names the movement of every kardex row, one per document type (S18)', () => {
    // The signed quantity says the direction; the kind says which document moved
    // the stock, so a reversal keeps its own kind.
    expect([...INVENTORY_MOVEMENT_KINDS]).toEqual([...INVENTORY_DOCUMENT_TYPES]);
  });

  it('keeps the audit events and target kinds of S22', () => {
    expect([...INVENTORY_AUDIT_EVENTS]).toEqual([
      'warehouse_created',
      'warehouse_renamed',
      'warehouse_default_changed',
      'warehouse_deactivated',
      'warehouse_reactivated',
      'negative_stock_enabled',
      'negative_stock_disabled',
    ]);
    expect([...INVENTORY_AUDIT_TARGET_KINDS]).toEqual(['warehouse', 'inventory_settings']);
  });

  it('publishes the shared outbox types of S22', () => {
    expect([...OUTBOX_EVENT_TYPES]).toEqual(['inventory_document_posted']);
  });
});

describe('inventory DTOs (S17-S23)', () => {
  it('shows a warehouse with its branch, its default flag and its state (S17)', () => {
    const warehouse: WarehouseSummary = {
      id: 'w1',
      branchId: 'b1',
      name: 'Almacén central',
      isDefault: true,
      isActive: true,
    };
    expect(warehouse.branchId).toBe('b1');
    expect(warehouse.isDefault).toBe(true);
  });

  it('carries a quantity as an exact decimal string, never a number (S6, S18)', () => {
    const balance: StockBalanceSummary = {
      warehouseId: 'w1',
      productId: 'p1',
      variantId: null,
      quantity: '12.5000',
      updatedAt: '2026-12-03T10:00:00.000Z',
    };
    const layer: StockLayerSummary = {
      id: 'l1',
      warehouseId: 'w1',
      productId: 'p1',
      variantId: null,
      receivedAt: '2026-12-03T10:00:00.000Z',
      documentId: 'd1',
      quantityReceived: '10.0000',
      quantityRemaining: '4.0000',
      unitCost: '19.99000000',
      currency: 'CUP',
    };

    expect([
      typeof balance.quantity,
      typeof balance.updatedAt,
      typeof layer.quantityRemaining,
      typeof layer.unitCost,
      typeof layer.receivedAt,
    ]).toEqual(['string', 'string', 'string', 'string', 'string']);
  });

  it('carries the signed kardex quantity and the cost of the layer it used (S18, S19)', () => {
    const entry: KardexEntry = {
      id: 'k1',
      warehouseId: 'w1',
      productId: 'p1',
      variantId: 'v1',
      documentId: 'd1',
      documentType: 'issue',
      lineNumber: 1,
      quantity: '-3.0000',
      unitCost: '19.99000000',
      currency: 'CUP',
      layerId: 'l1',
      uncovered: false,
      actorUserId: 'u1',
      occurredAt: '2026-12-03T10:00:00.000Z',
    };

    expect(entry.quantity.startsWith('-')).toBe(true);
    expect(entry.uncovered).toBe(false);
    expect(typeof entry.quantity).toBe('string');
  });

  it('describes a document with its lines and the document it reverses (S21)', () => {
    const request: CreateStockDocumentRequest = {
      warehouseId: 'w1',
      type: 'receipt',
      reason: 'Compra a proveedor',
      lines: [
        { productId: 'p1', variantId: null, quantity: '10', unitCost: '19.99', currency: 'CUP' },
      ],
    };
    const document: StockDocumentDetail = {
      id: 'd1',
      type: 'receipt',
      number: 1,
      warehouseId: 'w1',
      reason: request.reason,
      actorUserId: 'u1',
      occurredAt: '2026-12-03T10:00:00.000Z',
      status: 'posted',
      reversesDocumentId: null,
      lineCount: 1,
      lines: [
        {
          lineNumber: 1,
          productId: 'p1',
          variantId: null,
          quantity: '10.0000',
          unitCost: '19.99000000',
          currency: 'CUP',
        },
      ],
      // S19: what the document cost, per currency; two currencies are never added.
      costs: [{ currency: 'CUP', amount: '199.9' }],
    };
    const settings: InventorySettingsSummary = { allowNegativeStock: false };

    expect(document.status).toBe('posted');
    expect(document.costs).toEqual([{ currency: 'CUP', amount: '199.9' }]);
    expect(document.lines[0]?.quantity).toBe('10.0000');
    expect(request.lines[0]?.unitCost).toBe('19.99');
    // S23: the setting is off by default.
    expect(settings.allowNegativeStock).toBe(false);
  });
});

/** The query values of a path, decoded; the package has no `URLSearchParams`. */
function queryOf(path: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const pair of (path.split('?')[1] ?? '').split('&')) {
    const [name, value = ''] = pair.split('=');
    values.set(decodeURIComponent(name ?? ''), decodeURIComponent(value));
  }
  return values;
}

describe('inventory paths (S17-S23)', () => {
  it('hangs every endpoint under the inventory prefix', () => {
    for (const path of Object.values(INVENTORY_PATHS)) {
      expect(path.startsWith(`${API_V1_BASE_PATH}/inventory/`), path).toBe(true);
    }
  });

  it('builds the path of one warehouse from the id the list returned (S17)', () => {
    expect(inventoryWarehousePath('w1')).toBe(`${API_V1_BASE_PATH}/inventory/warehouses/w1`);
    expect(inventoryWarehousePath('w1', 'deactivate')).toBe(
      `${API_V1_BASE_PATH}/inventory/warehouses/w1/deactivate`,
    );
    expect(inventoryWarehousePath('w1', 'reactivate')).toBe(
      `${API_V1_BASE_PATH}/inventory/warehouses/w1/reactivate`,
    );
    expect(inventoryWarehouseDefaultPath('w1')).toBe(
      `${API_V1_BASE_PATH}/inventory/warehouses/w1/default`,
    );
    // Encoded, so a value with a slash cannot name another route.
    expect(inventoryWarehousePath('a/b')).toBe(`${API_V1_BASE_PATH}/inventory/warehouses/a%2Fb`);
  });

  it('builds the path of one document and of its reversal (S21)', () => {
    expect(inventoryDocumentPath('d1')).toBe(`${API_V1_BASE_PATH}/inventory/documents/d1`);
    expect(inventoryDocumentPath('d1', 'reversal')).toBe(
      `${API_V1_BASE_PATH}/inventory/documents/d1/reversal`,
    );
  });

  it('filters balances, kardex and layers by warehouse, product and variant (S18, S19)', () => {
    const kardex = queryOf(
      inventoryKardexPath({
        warehouseId: 'w1',
        productId: 'p1',
        variantId: 'v1',
        limit: 20,
        cursor: 'c1',
      }),
    );
    expect(kardex.get('warehouseId')).toBe('w1');
    expect(kardex.get('productId')).toBe('p1');
    expect(kardex.get('variantId')).toBe('v1');
    expect(kardex.get('limit')).toBe('20');
    expect(kardex.get('cursor')).toBe('c1');

    const balances = queryOf(inventoryBalancesPath({ warehouseId: 'w1' }));
    expect(balances.get('warehouseId')).toBe('w1');
    // Absent filters are left out, so the API lists everything.
    expect(balances.has('productId')).toBe(false);

    const layers = queryOf(inventoryLayersPath({ warehouseId: 'w1', productId: 'p1' }));
    expect(layers.get('warehouseId')).toBe('w1');
    expect(layers.get('productId')).toBe('p1');
    // The paths without a query stay clean.
    expect(inventoryKardexPath({})).toBe(`${API_V1_BASE_PATH}/inventory/kardex`);
    expect(inventoryBalancesPath({})).toBe(`${API_V1_BASE_PATH}/inventory/balances`);
    expect(inventoryLayersPath({})).toBe(`${API_V1_BASE_PATH}/inventory/layers`);
  });
});
