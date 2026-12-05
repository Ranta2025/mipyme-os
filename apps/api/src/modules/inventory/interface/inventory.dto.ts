import {
  INVENTORY_ERROR_MESSAGES,
  INVENTORY_PAGE_DEFAULT_LIMIT,
  INVENTORY_PAGE_MAX_LIMIT,
  INVENTORY_VALIDATION_MESSAGES,
  type CreateStockDocumentLineRequest,
  type CreateStockDocumentRequest,
  type CreateWarehouseRequest,
  type InventoryDocumentType,
  type RenameWarehouseRequest,
  type ReverseStockDocumentRequest,
  type UpdateInventorySettingsRequest,
} from '@mipyme-os/contracts';
import { ApiErrorException } from '../../../platform/http/api-error.exception';
import { VALIDATION_ERROR } from '../../../platform/http/error-envelope';
import type { FieldError } from '@mipyme-os/contracts';
import { normalizeInventoryUuid } from '../domain/inventory-id';
import { decodeKardexCursor, type KardexCursor } from '../domain/kardex-cursor';
import type { StockDocumentQuery } from '../application/ports/inventory-document.repository';
import type { KardexReadQuery, StockReadQuery } from '../application/stock-read.service';

/**
 * Bodies and query strings of the inventory endpoints (S17, S21, S23).
 *
 * The validation is plain TypeScript instead of `class-validator`, like the identity
 * and catalog bodies: no dependency is added and every problem carries the field it
 * belongs to, so the envelope sends the message in `details` and again in
 * `fieldErrors` and the screen places it next to the right input.
 *
 * The split between this file and the domain is deliberate:
 *
 * - here a value is checked for its **shape** — an id that can be an id, a quantity
 *   written as a string instead of a `number`, a list that is a list;
 * - the domain checks the **content** — the decimal, its scale, its sign, the weight
 *   rule of the product and every rule of the document — because those rules belong to
 *   the block and not to its transport.
 *
 * The business never appears in a body: it comes from the session (S7).
 */
interface Issue {
  /** Name of the body or query field, as the request sends it. */
  readonly field: string;
  readonly message: string;
}

/** Message of the one query rule the contract has no text for (S18). */
export const INVENTORY_QUERY_MESSAGES = {
  cursorInvalid: 'El cursor de la página no es válido.',
} as const;

function reject(issues: readonly Issue[]): void {
  if (issues.length === 0) {
    return;
  }
  const fieldErrors: readonly FieldError[] = issues.map((issue) => ({
    field: issue.field,
    message: issue.message,
  }));
  throw new ApiErrorException(
    400,
    VALIDATION_ERROR,
    [...new Set(issues.map((issue) => issue.message))],
    fieldErrors,
  );
}

function source(body: unknown): Record<string, unknown> {
  return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
}

/**
 * A reference the body must carry as a uuid. `undefined` records the issue, so the
 * caller can keep parsing the rest of the body and answer every problem at once.
 */
function requiredId(
  values: Record<string, unknown>,
  name: string,
  field: string,
  message: string,
  issues: Issue[],
): string {
  const id = normalizeInventoryUuid(values[name]);
  if (id === undefined) {
    issues.push({ field, message });
    return '';
  }
  return id;
}

/** An optional reference: absent and `null` are `null`, anything else must be a uuid. */
function optionalId(
  values: Record<string, unknown>,
  name: string,
  field: string,
  issues: Issue[],
  message = INVENTORY_ERROR_MESSAGES.validation,
): string | null {
  const value = values[name];
  if (value === undefined || value === null) {
    return null;
  }
  const id = normalizeInventoryUuid(value);
  if (id === undefined) {
    issues.push({ field, message });
    return null;
  }
  return id;
}

/** A decimal the body must send as text, never as a JSON number (S6). */
function decimalText(
  values: Record<string, unknown>,
  name: string,
  field: string,
  issues: Issue[],
  messages: { readonly required: string; readonly invalid: string },
  optional = false,
): string | null {
  const value = values[name];
  if (value === undefined || value === null || value === '') {
    if (optional) {
      return null;
    }
    issues.push({ field, message: messages.required });
    return null;
  }
  if (typeof value !== 'string') {
    // A `number` already lost its exactness upstream, so it never reaches the domain.
    issues.push({ field, message: messages.invalid });
    return null;
  }
  return value;
}

/** `POST /api/v1/inventory/warehouses` (S17). */
export function parseCreateWarehouseRequest(body: unknown): CreateWarehouseRequest {
  const values = source(body);
  const issues: Issue[] = [];
  const branchId = requiredId(
    values,
    'branchId',
    'branchId',
    INVENTORY_VALIDATION_MESSAGES.warehouseBranchRequired,
    issues,
  );
  // The name is trimmed and bounded by the domain; a non-string is a shape problem.
  const name = typeof values['name'] === 'string' ? values['name'] : '';
  if (typeof values['name'] !== 'string') {
    issues.push({ field: 'name', message: INVENTORY_VALIDATION_MESSAGES.warehouseNameRequired });
  }
  reject(issues);
  return { branchId, name };
}

/** `PATCH /api/v1/inventory/warehouses/:warehouseId` (S17). */
export function parseRenameWarehouseRequest(body: unknown): RenameWarehouseRequest {
  const values = source(body);
  if (typeof values['name'] !== 'string') {
    reject([{ field: 'name', message: INVENTORY_VALIDATION_MESSAGES.warehouseNameRequired }]);
  }
  return { name: values['name'] as string };
}

/** `PUT /api/v1/inventory/settings` (S23): one boolean and nothing else. */
export function parseUpdateInventorySettingsRequest(body: unknown): UpdateInventorySettingsRequest {
  const values = source(body);
  const value = values['allowNegativeStock'];
  if (typeof value !== 'boolean') {
    reject([
      { field: 'allowNegativeStock', message: INVENTORY_VALIDATION_MESSAGES.negativeStockRequired },
    ]);
  }
  return { allowNegativeStock: value as boolean };
}

/**
 * `POST /api/v1/inventory/documents` (S21).
 *
 * The type is read here so a body that names none is refused next to `type`; whether
 * this endpoint posts that type is the use case's decision (T17 posts the entries).
 */
export function parseCreateStockDocumentRequest(body: unknown): CreateStockDocumentRequest {
  const values = source(body);
  const issues: Issue[] = [];

  const warehouseId = requiredId(
    values,
    'warehouseId',
    'warehouseId',
    INVENTORY_VALIDATION_MESSAGES.warehouseRequired,
    issues,
  );

  const rawType = values['type'];
  if (
    rawType !== 'receipt' &&
    rawType !== 'adjustment_in' &&
    rawType !== 'adjustment_out' &&
    rawType !== 'issue'
  ) {
    issues.push({ field: 'type', message: INVENTORY_VALIDATION_MESSAGES.documentTypeInvalid });
  }

  const rawReason = values['reason'];
  let reason: string | null = null;
  if (rawReason !== undefined && rawReason !== null) {
    if (typeof rawReason !== 'string') {
      issues.push({
        field: 'reason',
        message: INVENTORY_VALIDATION_MESSAGES.documentReasonInvalid,
      });
    } else {
      reason = rawReason;
    }
  }

  const rawLines = values['lines'];
  const lines: CreateStockDocumentLineRequest[] = [];
  if (!Array.isArray(rawLines)) {
    issues.push({ field: 'lines', message: INVENTORY_VALIDATION_MESSAGES.documentLinesRequired });
  } else {
    for (const rawLine of rawLines) {
      const line = source(rawLine);
      const productId = requiredId(
        line,
        'productId',
        'productId',
        INVENTORY_VALIDATION_MESSAGES.documentLineProductRequired,
        issues,
      );
      const variantId = optionalId(line, 'variantId', 'variantId', issues);
      const quantity = decimalText(line, 'quantity', 'quantity', issues, {
        required: INVENTORY_VALIDATION_MESSAGES.quantityRequired,
        invalid: INVENTORY_VALIDATION_MESSAGES.quantityInvalid,
      });
      const unitCost = decimalText(
        line,
        'unitCost',
        'unitCost',
        issues,
        {
          required: INVENTORY_ERROR_MESSAGES.invalidUnitCost,
          invalid: INVENTORY_VALIDATION_MESSAGES.unitCostInvalid,
        },
        true,
      );
      const rawCurrency = line['currency'];
      let currency: string | null = null;
      if (rawCurrency !== undefined && rawCurrency !== null && rawCurrency !== '') {
        if (typeof rawCurrency !== 'string') {
          issues.push({ field: 'currency', message: INVENTORY_ERROR_MESSAGES.invalidCurrency });
        } else {
          currency = rawCurrency;
        }
      }
      lines.push({
        productId,
        variantId,
        quantity: quantity ?? '',
        unitCost,
        currency,
      });
    }
  }

  reject(issues);
  return {
    warehouseId,
    type: rawType as CreateStockDocumentRequest['type'],
    reason,
    lines,
  };
}

/**
 * `POST /api/v1/inventory/documents/:documentId/reversal` (S21).
 *
 * The inverse document is built from the stored one, so the body only carries why.
 * A reason that is not text is a shape problem here; an absent or blank one is the
 * domain's refusal, with the contract's message next to `reason`, because the rule
 * (a correction says what it corrects) belongs to the block and not to its transport.
 */
export function parseReverseStockDocumentRequest(body: unknown): ReverseStockDocumentRequest {
  const values = source(body);
  const rawReason = values['reason'];
  if (rawReason !== undefined && rawReason !== null && typeof rawReason !== 'string') {
    reject([{ field: 'reason', message: INVENTORY_VALIDATION_MESSAGES.documentReasonInvalid }]);
  }
  return { reason: typeof rawReason === 'string' ? rawReason : '' };
}

/** A page limit from a query string: capped, and the default when unreadable (S18). */
function pageLimit(raw: unknown): number {
  if (typeof raw !== 'string') {
    return INVENTORY_PAGE_DEFAULT_LIMIT;
  }
  const parsed = Number(raw.trim());
  if (!Number.isInteger(parsed) || parsed < 1) {
    return INVENTORY_PAGE_DEFAULT_LIMIT;
  }
  return Math.min(parsed, INVENTORY_PAGE_MAX_LIMIT);
}

function queryId(values: Record<string, unknown>, name: string, issues: Issue[]): string | null {
  const value = values[name];
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const id = normalizeInventoryUuid(value);
  if (id === undefined) {
    issues.push({ field: name, message: INVENTORY_ERROR_MESSAGES.validation });
    return null;
  }
  return id;
}

function stockKeyOf(values: Record<string, unknown>): {
  readonly warehouseId: string | null;
  readonly productId: string | null;
  readonly variantId: string | null;
  readonly issues: Issue[];
} {
  const issues: Issue[] = [];
  return {
    warehouseId: queryId(values, 'warehouseId', issues),
    productId: queryId(values, 'productId', issues),
    variantId: queryId(values, 'variantId', issues),
    issues,
  };
}

/** `GET /api/v1/inventory/balances` (S18). */
export function parseStockBalanceQuery(query: unknown): StockReadQuery {
  const values = source(query);
  const key = stockKeyOf(values);
  reject(key.issues);
  return {
    warehouseId: key.warehouseId,
    productId: key.productId,
    variantId: key.variantId,
    limit: pageLimit(values['limit']),
  };
}

/** `GET /api/v1/inventory/layers` (S19). */
export function parseStockLayerQuery(query: unknown): StockReadQuery {
  const values = source(query);
  const key = stockKeyOf(values);
  reject(key.issues);
  return {
    warehouseId: key.warehouseId,
    productId: key.productId,
    variantId: key.variantId,
    limit: pageLimit(values['limit']),
  };
}

function cursorOf(values: Record<string, unknown>, issues: Issue[]): KardexCursor | undefined {
  const raw = values['cursor'];
  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }
  if (typeof raw !== 'string') {
    issues.push({ field: 'cursor', message: INVENTORY_QUERY_MESSAGES.cursorInvalid });
    return undefined;
  }
  const cursor = decodeKardexCursor(raw);
  if (cursor === undefined) {
    issues.push({ field: 'cursor', message: INVENTORY_QUERY_MESSAGES.cursorInvalid });
    return undefined;
  }
  return cursor;
}

/** `GET /api/v1/inventory/kardex` (S18): newest first, with an opaque cursor. */
export function parseKardexQuery(query: unknown): KardexReadQuery {
  const values = source(query);
  const key = stockKeyOf(values);
  const documentId = queryId(values, 'documentId', key.issues);
  const cursor = cursorOf(values, key.issues);
  reject(key.issues);
  return {
    warehouseId: key.warehouseId,
    productId: key.productId,
    variantId: key.variantId,
    documentId,
    limit: pageLimit(values['limit']),
    ...(cursor === undefined ? {} : { cursor }),
  };
}

/** `GET /api/v1/inventory/documents` (S21): newest first, with an opaque cursor. */
export function parseStockDocumentListQuery(query: unknown): StockDocumentQuery {
  const values = source(query);
  const issues: Issue[] = [];
  const warehouseId = queryId(values, 'warehouseId', issues);
  const rawType = values['type'];
  let type: InventoryDocumentType | null = null;
  if (rawType !== undefined && rawType !== null && rawType !== '') {
    if (
      rawType !== 'receipt' &&
      rawType !== 'adjustment_in' &&
      rawType !== 'adjustment_out' &&
      rawType !== 'issue' &&
      rawType !== 'reversal'
    ) {
      issues.push({ field: 'type', message: INVENTORY_VALIDATION_MESSAGES.documentTypeInvalid });
    } else {
      type = rawType;
    }
  }
  reject(issues);
  return {
    warehouseId,
    type,
    limit: pageLimit(values['limit']),
  };
}
