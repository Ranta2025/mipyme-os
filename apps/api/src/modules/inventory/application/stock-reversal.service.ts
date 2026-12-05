import {
  type InventoryManualDocumentType,
  type ReverseStockDocumentRequest,
  type StockDocumentCostSummary,
  type StockDocumentDetail,
  type StockDocumentLineSummary,
} from '@mipyme-os/contracts';
import Decimal from 'decimal.js';
import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { Clock } from '../domain/ports/clock.port';
import type { InventoryActorRepository } from './ports/inventory-actor.repository';
import type { InventoryDocumentRepository } from './ports/inventory-document.repository';
import type { KardexRepository } from './ports/kardex.repository';
import type { OutboxRepository } from './ports/outbox.repository';
import type {
  StockBalance,
  StockBalanceRepository,
  StockKey,
} from './ports/stock-balance.repository';
import type { StockLayerRepository, StockLayerRow } from './ports/stock-layer.repository';
import type { WarehouseRepository } from './ports/warehouse.repository';
import type { InventorySession } from './inventory-actor';
import { requireInventoryManager } from './inventory-actor';
import { toStockDocumentDetail } from './inventory-views';
import { documentSign, reversalSign, signedQuantity } from '../domain/document';
import { stockLockOrder, type StockLockKey } from '../domain/lock-order';
import {
  assertEntryLayersIntact,
  assertReversible,
  reducedRemaining,
  restoredRemaining,
} from '../domain/reversal';
import { assertDocumentReasonValue, requireDocumentReason } from '../domain/inventory-values';
import { UnknownDocumentError, UnknownWarehouseError } from '../domain/inventory-errors';

/**
 * Reversing a posted document (S21).
 *
 * A document is never edited: a mistake is corrected by the inverse document, which
 * references the original and is allowed once. The reversal is written by this use
 * case as a `reversal` document with its own number, the warehouse of the original,
 * the reason the person types and lines that mirror the original's, and it moves the
 * stock the other way:
 *
 * - **reversing an entry** consumes exactly the layers the entry created. It is refused
 *   with the `409` of the contract once a later exit consumed part of one of them: the
 *   inverse of a receipt must take back what the receipt put in, and stock somebody else
 *   already took cannot be taken back twice;
 * - **reversing an exit** puts back, layer by layer, what each of its kardex rows took,
 *   and the part no layer covered (S23) comes back to the balance only.
 *
 * One transaction, with the same lock order as a posting (S20): the actor row, the
 * correction scope of the document (an advisory transaction lock keyed by the document,
 * because the append-only table cannot be locked `FOR UPDATE`), the warehouse, the
 * counter of `reversal`, then the balance rows in the fixed order of `lock-order.ts`,
 * and only then the layer rows. The scope lock is what makes two corrections of one
 * document serialise: the second one waits, reads the reversal the first committed and
 * answers `409`; the partial unique index on `reverses_document_id` is the database's
 * own last word if a writer ever raced past it.
 *
 * Every kardex row of the original is mirrored with the opposite sign, so the balance —
 * which S18 defines as the sum of the kardex rows — moves by exactly the mirrored
 * quantities and the two never drift apart. An uncovered row of an exit is mirrored with
 * `uncovered = true` and no layer, which is the only shape the kardex accepts for a row
 * without a layer.
 */
export const STOCK_REVERSAL_SERVICE = Symbol('StockReversalService');

export interface StockReversalServiceDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly actors: InventoryActorRepository;
  readonly warehouses: WarehouseRepository;
  readonly documents: InventoryDocumentRepository;
  readonly balances: StockBalanceRepository;
  readonly layers: StockLayerRepository;
  readonly kardex: KardexRepository;
  readonly outbox: OutboxRepository;
  readonly clock: Clock;
}

/** Precision of decision 0001: 40 significant digits, never exponential notation. */
const DECIMAL = Decimal.clone({ precision: 40, toExpPos: 1e9, toExpNeg: -1e9 });

function keyOf(key: StockLockKey): string {
  return `${key.warehouseId}|${key.productId}|${key.variantId ?? ''}`;
}

function absolute(quantity: string): string {
  return new DECIMAL(quantity).abs().toString();
}

export class StockReversalService {
  constructor(private readonly deps: StockReversalServiceDependencies) {}

  /** `POST /inventory/documents/:documentId/reversal` (S21). */
  async reverse(
    session: InventorySession,
    documentId: string,
    input: ReverseStockDocumentRequest,
  ): Promise<StockDocumentDetail> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireInventoryManager(this.deps.actors, session);
      const reason = requireDocumentReason(assertDocumentReasonValue(input.reason));

      // S21: the correction scope of the document is the serialisation point of its
      // reversals (the append-only row cannot be locked `FOR UPDATE`).
      const original = await this.deps.documents.lockInBusiness(documentId, actor.businessId);
      if (original === undefined) {
        throw new UnknownDocumentError();
      }
      const existing = await this.deps.documents.findReversalOf(original.id, actor.businessId);
      assertReversible({
        id: original.id,
        type: original.type,
        status: original.status,
        reversesDocumentId: original.reversesDocumentId,
        isReversed: existing !== undefined,
      });
      // `assertReversible` already refused a `reversal`: every document here is one of
      // the four manual types, which are the ones the sign table covers (S21).
      const originalType = original.type as InventoryManualDocumentType;
      const sign = reversalSign(originalType);

      const detail = await this.deps.documents.findDetail(original.id, actor.businessId);
      if (detail === undefined) {
        throw new UnknownDocumentError();
      }
      // A correction of a document of a warehouse that was deactivated afterwards is
      // still posted: the stock is being put back where it came from, and a warehouse
      // that still holds stock cannot be deactivated in the first place (S17).
      const warehouse = await this.deps.warehouses.lockInBusiness(
        original.warehouseId,
        actor.businessId,
      );
      if (warehouse === undefined) {
        throw new UnknownWarehouseError();
      }

      const rows = await this.deps.kardex.listByDocument(actor.businessId, original.id);

      // S21: the reversal has its own counter, taken before the balances like a posting.
      const number = (await this.deps.documents.lockCounter(actor.businessId, 'reversal')) + 1;

      // S20: the balance rows of every key, in the fixed order of the domain.
      const keys = stockLockOrder<StockLockKey>(
        detail.lines.map((line) => ({
          warehouseId: original.warehouseId,
          productId: line.productId,
          variantId: line.variantId,
        })),
      );
      const balances = new Map<string, StockBalance>();
      for (const key of keys) {
        const stockKey: StockKey = {
          businessId: actor.businessId,
          warehouseId: key.warehouseId,
          productId: key.productId,
          variantId: key.variantId,
        };
        balances.set(keyOf(key), await this.deps.balances.lockOrCreate(stockKey));
      }

      // S20, S21: the layers of the document, locked in the one layer order of the
      // module — the key (warehouse, product, variant) and then the FIFO order of the
      // key — which is the direction the exit takes the same layers in, so neither can
      // deadlock against the other.
      const layers = new Map<string, StockLayerRow>();
      if (documentSign(originalType) === 1) {
        // Reversing an entry takes back its own layers, so each must still be whole.
        const own = await this.deps.layers.lockByDocument(original.id, actor.businessId);
        assertEntryLayersIntact(own);
        for (const layer of own) {
          layers.set(layer.id, layer);
        }
      } else {
        const layerIds = rows
          .map((row) => row.layerId)
          .filter((layerId): layerId is string => layerId !== null);
        for (const layer of await this.deps.layers.lockByIds(actor.businessId, layerIds)) {
          layers.set(layer.id, layer);
        }
      }

      const document = await this.deps.documents.insertDocument({
        businessId: actor.businessId,
        type: 'reversal',
        number,
        warehouseId: original.warehouseId,
        reason,
        actorUserId: actor.id,
        occurredAt: now,
        reversesDocumentId: original.id,
      });
      await this.deps.documents.insertLines(
        detail.lines.map((line) => ({
          businessId: actor.businessId,
          documentId: document.id,
          lineNumber: line.lineNumber,
          productId: line.productId,
          variantId: line.variantId,
          quantity: line.quantity,
          // S21: the lines mirror the original's, cost included, so the correction
          // reads like the document it corrects.
          unitCost: line.unitCost,
          currency: line.currency,
        })),
      );

      const totals = new Map<string, Decimal>();
      const movedByLine = new Map<number, Decimal>();

      for (const row of rows) {
        const quantity = absolute(row.quantity);
        movedByLine.set(
          row.lineNumber,
          (movedByLine.get(row.lineNumber) ?? new DECIMAL(0)).plus(new DECIMAL(quantity)),
        );

        if (row.layerId !== null) {
          const layer = layers.get(row.layerId);
          if (layer === undefined) {
            throw new Error('La capa que el documento movió no se leyó bajo el bloqueo.');
          }
          // S19, S21: an entry gives its layer back (it must be whole), an exit takes
          // back exactly what it consumed.
          const remaining =
            documentSign(originalType) === 1
              ? reducedRemaining(layer.quantityRemaining, quantity)
              : restoredRemaining(layer, quantity);
          const updated = await this.deps.layers.setRemaining({
            id: layer.id,
            businessId: actor.businessId,
            quantityRemaining: remaining,
          });
          layers.set(updated.id, updated);
        }

        // S18, S21: one row mirrored per row of the original, opposite sign, same
        // layer and same cost. An uncovered row stays uncovered: it has no layer.
        await this.deps.kardex.append({
          businessId: actor.businessId,
          warehouseId: original.warehouseId,
          productId: row.productId,
          variantId: row.variantId,
          documentId: document.id,
          lineNumber: row.lineNumber,
          layerId: row.layerId,
          uncovered: row.uncovered,
          quantity: signedQuantity(sign, quantity),
          unitCost: row.unitCost,
          currency: row.currency,
          actorUserId: actor.id,
          occurredAt: now,
        });
        const currency = row.currency;
        const amount = new DECIMAL(quantity).times(new DECIMAL(row.unitCost));
        const current = totals.get(currency);
        totals.set(currency, current === undefined ? amount : current.plus(amount));
      }

      for (const line of detail.lines) {
        const moved = movedByLine.get(line.lineNumber);
        if (moved === undefined || !moved.eq(new DECIMAL(line.quantity))) {
          // The kardex is the source of truth of the stock (S18): a document whose rows
          // do not add up to its line cannot be mirrored, and posting it would drift the
          // balance away from the kardex.
          throw new Error('Las filas del kardex no suman la cantidad de la línea del documento.');
        }
        const balance = balances.get(
          keyOf({
            warehouseId: original.warehouseId,
            productId: line.productId,
            variantId: line.variantId,
          }),
        );
        if (balance === undefined) {
          throw new Error('La clave de existencias de la línea no se bloqueó antes de revertirla.');
        }
        await this.deps.balances.add({
          id: balance.id,
          quantity: signedQuantity(sign, line.quantity),
          updatedAt: now,
        });
      }

      // S22: the reversal is a posted document, so it announces itself like one.
      await this.deps.outbox.append({
        businessId: actor.businessId,
        type: 'inventory_document_posted',
        payload: {
          documentId: document.id,
          type: 'reversal',
          number,
          warehouseId: original.warehouseId,
          occurredAt: now.toISOString(),
        },
        occurredAt: now,
      });

      const costs: readonly StockDocumentCostSummary[] = [...totals]
        .map(([currency, amount]) => ({ currency, amount: amount.toString() }))
        .sort((left, right) => (left.currency < right.currency ? -1 : 1));
      const lines: readonly StockDocumentLineSummary[] = detail.lines.map((line) => ({
        lineNumber: line.lineNumber,
        productId: line.productId,
        variantId: line.variantId,
        quantity: line.quantity,
        unitCost: line.unitCost,
        currency: line.currency,
      }));

      return toStockDocumentDetail({
        document: { ...document, lineCount: lines.length },
        lines,
        costs,
      });
    });
  }
}
