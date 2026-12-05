import {
  INVENTORY_ERROR_MESSAGES,
  INVENTORY_VALIDATION_MESSAGES,
  type CreateStockDocumentRequest,
  type InventoryDocumentType,
  type StockDocumentDetail,
  type StockDocumentListResponse,
} from '@mipyme-os/contracts';
import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { Clock } from '../domain/ports/clock.port';
import type { InventoryActorRepository } from './ports/inventory-actor.repository';
import type { InventoryAuditRepository } from './ports/inventory-audit.repository';
import type {
  InventoryDocumentRepository,
  StockDocumentQuery,
} from './ports/inventory-document.repository';
import type { KardexRepository } from './ports/kardex.repository';
import type { OutboxRepository } from './ports/outbox.repository';
import type { StockBalanceRepository } from './ports/stock-balance.repository';
import type { StockFactsReader } from './ports/stock-facts.reader';
import type { StockLayerRepository } from './ports/stock-layer.repository';
import type { WarehouseRepository } from './ports/warehouse.repository';
import type { InventorySession } from './inventory-actor';
import { requireInventoryManager, requireInventoryViewer } from './inventory-actor';
import { toStockDocumentDetail, toStockDocumentSummary } from './inventory-views';
import { stockLockOrder, type StockLockKey } from '../domain/lock-order';
import {
  assertDocumentLines,
  isManualDocumentType,
  type ResolvedDocumentLine,
} from '../domain/document';
import { assertDocumentReasonValue, assertRequiredId } from '../domain/inventory-values';
import {
  InventoryValidationError,
  UnknownDocumentError,
  UnknownProductError,
  UnknownVariantError,
  UnknownWarehouseError,
} from '../domain/inventory-errors';

/**
 * Posting a stock document and reading the posted ones (S18, S19, S21, S22).
 *
 * This task posts the two **entry** types, `receipt` and `adjustment_in`; the exits
 * (`issue`, `adjustment_out`), the reversal and the negative-stock path arrive with
 * T18. A body that names an exit type is refused as a type this endpoint does not
 * accept yet, with the contract's own message next to `type`, instead of half posting
 * a document.
 *
 * One posting is one transaction, and this is the whole of it:
 *
 * 1. the actor row is locked and its permission read from the database (S24);
 * 2. the warehouse is locked and must be active: a movement needs a usable warehouse;
 * 3. every line resolves the catalog facts of its product through the catalog's public
 *    port, inside this transaction, so the product cannot change under the check;
 *    `assertDocumentLines` then applies the rules of S18, S19 and S21 (stockable only,
 *    the variant rule, the weight rule, the cost pair and no duplicate key);
 * 4. the counter of `(business, type)` is locked and the number is the next one, so two
 *    concurrent receipts get 1 and 2 (S21);
 * 5. the balance rows are locked in the fixed order of `lock-order.ts` — warehouse,
 *    product, variant ascending — after inserting the missing ones with
 *    `ON CONFLICT DO NOTHING`, so a line list sorted here cannot deadlock with another
 *    posting that names the same keys in the opposite order (S20);
 * 6. the document and its lines are inserted (the document is never edited), one FIFO
 *    layer per entry line with `received_at` = the document instant (S19), one kardex
 *    row per line naming that layer (S18) and the balance is moved by the line quantity;
 * 7. one `outbox_event` announces the posting in the same transaction (S22), and the
 *    answer is the document with its lines.
 *
 * Lock order: actor, warehouse, counter, balances. Every write of this block takes the
 * same classes in the same order.
 */
export const STOCK_DOCUMENT_SERVICE = Symbol('StockDocumentService');

export interface StockDocumentServiceDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly actors: InventoryActorRepository;
  readonly warehouses: WarehouseRepository;
  readonly documents: InventoryDocumentRepository;
  readonly balances: StockBalanceRepository;
  readonly layers: StockLayerRepository;
  readonly kardex: KardexRepository;
  readonly outbox: OutboxRepository;
  readonly stockFacts: StockFactsReader;
  readonly audit: InventoryAuditRepository;
  readonly clock: Clock;
}

/** The document types this task posts; T18 adds the two exits and the reversal. */
const ENTRY_TYPES: ReadonlySet<InventoryDocumentType> = new Set<InventoryDocumentType>([
  'receipt',
  'adjustment_in',
]);

function keyOf(key: StockLockKey): string {
  return `${key.warehouseId}|${key.productId}|${key.variantId ?? ''}`;
}

export class StockDocumentService {
  constructor(private readonly deps: StockDocumentServiceDependencies) {}

  /** `POST /inventory/documents` (S21): a receipt or an entrance adjustment. */
  async post(
    session: InventorySession,
    input: CreateStockDocumentRequest,
  ): Promise<StockDocumentDetail> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireInventoryManager(this.deps.actors, session);

      // S21: the body names one of the manual types. This task posts the entries; an
      // exit is a type the endpoint does not accept yet, so it is refused before
      // anything is written instead of being half posted.
      const type = input.type;
      if (!isManualDocumentType(type) || !ENTRY_TYPES.has(type)) {
        throw new InventoryValidationError(
          INVENTORY_VALIDATION_MESSAGES.documentTypeInvalid,
          'type',
        );
      }
      const reason = assertDocumentReasonValue(input.reason);

      const warehouse = await this.deps.warehouses.lockInBusiness(
        assertRequiredId(
          input.warehouseId,
          INVENTORY_VALIDATION_MESSAGES.warehouseRequired,
          'warehouseId',
        ),
        actor.businessId,
      );
      if (warehouse === undefined) {
        throw new UnknownWarehouseError();
      }
      if (!warehouse.isActive) {
        // A movement needs a warehouse that can receive it; the contract has no own
        // message for this state, so the neutral one travels next to the field.
        throw new InventoryValidationError(INVENTORY_ERROR_MESSAGES.validation, 'warehouseId');
      }

      // The facts of every product, resolved inside this transaction (S18). The
      // domain receives plain data and never imports the catalog module.
      const resolved: ResolvedDocumentLine[] = [];
      for (const line of input.lines) {
        const productId = assertRequiredId(
          line.productId,
          INVENTORY_VALIDATION_MESSAGES.documentLineProductRequired,
          'productId',
        );
        const variantId = line.variantId ?? null;
        const facts = await this.deps.stockFacts.find({
          businessId: actor.businessId,
          productId,
          variantId,
        });
        if (facts === undefined) {
          throw new UnknownProductError();
        }
        // A variant id that is no row of the business is a 404; one that belongs to
        // another product is the 400 the domain refuses.
        if (variantId !== null && facts.variant === null) {
          throw new UnknownVariantError();
        }
        resolved.push({
          line: {
            productId,
            variantId,
            quantity: line.quantity,
            unitCost: line.unitCost ?? undefined,
            currency: line.currency ?? undefined,
          },
          facts: {
            productId: facts.productId,
            type: facts.type,
            soldByWeight: facts.soldByWeight,
            variantIds: facts.variantIds,
          },
        });
      }
      const lines = assertDocumentLines(type, resolved);

      // S21: the counter of the (business, type) pair is the serialisation point of
      // the numbering, and it is taken before the balances.
      const number = (await this.deps.documents.lockCounter(actor.businessId, type)) + 1;

      // S20: the balance rows, in the fixed order of the domain.
      const keys = stockLockOrder<StockLockKey>(
        lines.map((line) => ({
          warehouseId: warehouse.id,
          productId: line.productId,
          variantId: line.variantId,
        })),
      );
      const balances = new Map<string, { readonly id: string }>();
      for (const key of keys) {
        const balance = await this.deps.balances.lockOrCreate({
          businessId: actor.businessId,
          warehouseId: key.warehouseId,
          productId: key.productId,
          variantId: key.variantId,
        });
        balances.set(keyOf(key), balance);
      }

      const document = await this.deps.documents.insertDocument({
        businessId: actor.businessId,
        type,
        number,
        warehouseId: warehouse.id,
        reason,
        actorUserId: actor.id,
        occurredAt: now,
      });
      await this.deps.documents.insertLines(
        lines.map((line, index) => ({
          businessId: actor.businessId,
          documentId: document.id,
          lineNumber: index + 1,
          productId: line.productId,
          variantId: line.variantId,
          quantity: line.quantity,
          unitCost: line.unitCost,
          currency: line.currency,
        })),
      );

      for (const [index, line] of lines.entries()) {
        if (line.unitCost === null || line.currency === null) {
          // `assertDocumentLines` refuses this for an entry; the guard keeps the
          // types honest instead of asserting twice.
          throw new InventoryValidationError(INVENTORY_ERROR_MESSAGES.missingUnitCost, 'unitCost');
        }
        // S19: one layer per entry line, received at the instant of the document.
        const layer = await this.deps.layers.create({
          businessId: actor.businessId,
          warehouseId: warehouse.id,
          productId: line.productId,
          variantId: line.variantId,
          documentId: document.id,
          quantityReceived: line.quantity,
          quantityRemaining: line.quantity,
          unitCost: line.unitCost,
          currency: line.currency,
          receivedAt: now,
        });
        // S18: one kardex row per line, naming the layer it added. Every request
        // sends positive quantities and the document type decides the sign (S21).
        await this.deps.kardex.append({
          businessId: actor.businessId,
          warehouseId: warehouse.id,
          productId: line.productId,
          variantId: line.variantId,
          documentId: document.id,
          lineNumber: index + 1,
          layerId: layer.id,
          uncovered: false,
          quantity: line.quantity,
          unitCost: line.unitCost,
          currency: line.currency,
          actorUserId: actor.id,
          occurredAt: now,
        });
        const balance = balances.get(
          keyOf({
            warehouseId: warehouse.id,
            productId: line.productId,
            variantId: line.variantId,
          }),
        );
        if (balance === undefined) {
          throw new Error('La clave de existencias de la línea no se bloqueó antes de escribirla.');
        }
        await this.deps.balances.add({ id: balance.id, quantity: line.quantity, updatedAt: now });
      }

      // S22: one event per posted document, in this same transaction.
      await this.deps.outbox.append({
        businessId: actor.businessId,
        type: 'inventory_document_posted',
        payload: {
          documentId: document.id,
          type,
          number,
          warehouseId: warehouse.id,
          occurredAt: now.toISOString(),
        },
        occurredAt: now,
      });

      return toStockDocumentDetail({
        document: { ...document, lineCount: lines.length },
        lines: lines.map((line, index) => ({
          lineNumber: index + 1,
          productId: line.productId,
          variantId: line.variantId,
          quantity: line.quantity,
          unitCost: line.unitCost,
          currency: line.currency,
        })),
      });
    });
  }

  /** `GET /inventory/documents` (S21): newest first, bounded page. */
  async list(
    session: InventorySession,
    query: StockDocumentQuery,
  ): Promise<StockDocumentListResponse> {
    return await this.deps.unitOfWork.run(async () => {
      const actor = await requireInventoryViewer(this.deps.actors, session);
      const page = await this.deps.documents.list(actor.businessId, query);
      return {
        documents: page.documents.map((document) => toStockDocumentSummary(document)),
      } satisfies StockDocumentListResponse;
    });
  }

  /** `GET /inventory/documents/:documentId` (S21). */
  async get(session: InventorySession, documentId: string): Promise<StockDocumentDetail> {
    return await this.deps.unitOfWork.run(async () => {
      const actor = await requireInventoryViewer(this.deps.actors, session);
      const detail = await this.deps.documents.findDetail(documentId, actor.businessId);
      if (detail === undefined) {
        throw new UnknownDocumentError();
      }
      return toStockDocumentDetail(detail);
    });
  }
}
