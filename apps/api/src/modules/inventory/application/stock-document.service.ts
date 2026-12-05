import {
  INVENTORY_ERROR_MESSAGES,
  INVENTORY_VALIDATION_MESSAGES,
  type CreateStockDocumentRequest,
  type StockDocumentCostSummary,
  type StockDocumentDetail,
  type StockDocumentListResponse,
} from '@mipyme-os/contracts';
import Decimal from 'decimal.js';
import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { Clock } from '../domain/ports/clock.port';
import type { InventoryActorRepository } from './ports/inventory-actor.repository';
import type { InventoryAuditRepository } from './ports/inventory-audit.repository';
import type {
  InventoryDocumentRepository,
  StockDocumentQuery,
} from './ports/inventory-document.repository';
import type { InventorySettingsRepository } from './ports/inventory-settings.repository';
import type { KardexRepository } from './ports/kardex.repository';
import type { OutboxRepository } from './ports/outbox.repository';
import type { StockBalance, StockBalanceRepository } from './ports/stock-balance.repository';
import type { StockFacts, StockFactsReader } from './ports/stock-facts.reader';
import type { StockLayerRepository, StockLayerRow } from './ports/stock-layer.repository';
import type { WarehouseRepository } from './ports/warehouse.repository';
import type { InventorySession } from './inventory-actor';
import { requireInventoryManager, requireInventoryViewer } from './inventory-actor';
import { toStockDocumentDetail, toStockDocumentSummary } from './inventory-views';
import { stockLockOrder, type StockLockKey } from '../domain/lock-order';
import {
  assertDocumentLines,
  documentSign,
  isManualDocumentType,
  signedQuantity,
  type ResolvedDocumentLine,
  type StockableLine,
} from '../domain/document';
import { consumeLayers, type FifoConsumption } from '../domain/fifo';
import { reducedRemaining } from '../domain/reversal';
import {
  assertDocumentReasonValue,
  assertRequiredId,
  requireDocumentReason,
} from '../domain/inventory-values';
import {
  InsufficientStockError,
  InventoryValidationError,
  UnknownDocumentError,
  UnknownProductError,
  UnknownVariantError,
  UnknownWarehouseError,
} from '../domain/inventory-errors';

/**
 * Posting a stock document and reading the posted ones (S18, S19, S21, S22, S23).
 *
 * The endpoint posts the four **manual** types: `receipt` and `adjustment_in` add stock
 * with a cost per line, `issue` and `adjustment_out` remove it and consume the FIFO
 * layers. A `reversal` is never named by a body: it has its own endpoint and its own use
 * case (`stock-reversal.service.ts`). A body that names one is refused with the
 * contract's own message next to `type`, instead of half posting a document.
 *
 * One posting is one transaction, and this is the whole of it:
 *
 * 1. the actor row is locked and its permission read from the database (S24);
 * 2. the warehouse is locked and must be active: a movement needs a usable warehouse;
 * 3. the catalog facts of every product of the document are read **under `FOR SHARE` on
 *    the product row**, product ids ascending, inside this transaction, so the product
 *    cannot change under the check: an edit of the frozen fields of S23 waits for this
 *    posting to commit, and a posting that starts after such an edit reads the committed
 *    fields and refuses what they no longer allow. `assertDocumentLines` then applies the
 *    rules of S18, S19 and S21 (stockable only, the variant rule, the weight rule, the
 *    cost pair — an entry carries it and an exit never does — and no duplicate key);
 * 4. the counter of `(business, type)` is locked and the number is the next one, so two
 *    concurrent receipts get 1 and 2 (S21);
 * 5. the balance rows are locked in the fixed order of `lock-order.ts` — warehouse,
 *    product, variant ascending — after inserting the missing ones with
 *    `ON CONFLICT DO NOTHING`, so a line list sorted here cannot deadlock with another
 *    posting that names the same keys in the opposite order (S20);
 * 6. an exit reads the negative-stock setting **under those locks** and plans every
 *    FIFO consumption before writing anything, so an insufficient stock refuses the whole
 *    posting with nothing stored (S20, S23);
 * 7. the document and its lines are inserted (the document is never edited); an entry
 *    writes one FIFO layer per line with `received_at` = the document instant, one kardex
 *    row naming that layer and moves the balance up (S18, S19), while an exit writes the
 *    remainders it consumed, one kardex row per layer with that layer's cost — plus one
 *    `uncovered` row for the part no layer covered — and moves the balance down;
 * 8. one `outbox_event` announces the posting in the same transaction (S22), and the
 *    answer is the document with its lines and what it cost per currency (S19).
 *
 * Lock order: actor, warehouse, the product rows of the catalog `share` in `id`
 * ascending order, counter, balances, then the layers of each key. Every write of this
 * block takes the same classes in the same order, and the catalog takes the actor, then
 * the product row `update`, so the two blocks never wait in a cycle: the guard of S23 is
 * a plain read of the inventory tables and holds no row of them.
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
  readonly settings: InventorySettingsRepository;
  readonly clock: Clock;
}

/** Precision of decision 0001: 40 significant digits, never exponential notation. */
const DECIMAL = Decimal.clone({ precision: 40, toExpPos: 1e9, toExpNeg: -1e9 });

/**
 * Currency of the uncovered part of an exit whose key never had a layer (S23):
 * `consumeLayers` answers `uncoveredCurrency: null` there because there is no layer
 * to take one from, and `inventory_kardex.currency` is `NOT NULL`, so the use case
 * chooses the default currency of the block and a cost of zero explicitly.
 */
const DEFAULT_COST_CURRENCY = 'CUP';

function keyOf(key: StockLockKey): string {
  return `${key.warehouseId}|${key.productId}|${key.variantId ?? ''}`;
}

/** One exit line planned under the balance lock, before anything is written (S20). */
interface ExitPlan {
  readonly key: StockLockKey;
  readonly lineNumber: number;
  readonly line: StockableLine;
  readonly balance: StockBalance;
  readonly consumption: FifoConsumption;
  /** Remainder of every layer the plan touches, by id, as it was read under the lock. */
  readonly remainders: ReadonlyMap<string, string>;
}

/** Adds `amount` to the bucket of its currency: two currencies are never added (S19). */
function addCost(totals: Map<string, Decimal>, currency: string, amount: Decimal): void {
  const current = totals.get(currency);
  totals.set(currency, current === undefined ? amount : current.plus(amount));
}

/** The cost of a document, per currency and sorted, as both the post and the read answer. */
function costSummaries(totals: Map<string, Decimal>): readonly StockDocumentCostSummary[] {
  return [...totals]
    .map(([currency, amount]) => ({ currency, amount: amount.toString() }))
    .sort((left, right) => (left.currency < right.currency ? -1 : 1));
}

export class StockDocumentService {
  constructor(private readonly deps: StockDocumentServiceDependencies) {}

  /**
   * `POST /inventory/documents` (S21): a receipt, an entrance adjustment, an exit
   * (`issue` or `adjustment_out`) or the negative-stock path of S23.
   */
  async post(
    session: InventorySession,
    input: CreateStockDocumentRequest,
  ): Promise<StockDocumentDetail> {
    return await this.deps.unitOfWork.run(async () => {
      const now = this.deps.clock.now();
      const actor = await requireInventoryManager(this.deps.actors, session);

      // S21: the body names one of the four manual types; a reversal has its own
      // endpoint, so a body that names it is refused before anything is written.
      const type = input.type;
      if (!isManualDocumentType(type)) {
        throw new InventoryValidationError(
          INVENTORY_VALIDATION_MESSAGES.documentTypeInvalid,
          'type',
        );
      }
      // S21: the type decides the sign, and every request sends positive quantities.
      const sign = documentSign(type);
      const exit = sign === -1;
      const rawReason = assertDocumentReasonValue(input.reason);
      // S21: an `issue` says why the stock left; every other manual type keeps the
      // reason optional, like an entrance or an exit adjustment.
      const reason = type === 'issue' ? requireDocumentReason(rawReason) : rawReason;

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

      // S23: the product rows of the whole document are read **and locked `share`** before
      // anything else that a concurrent request could wait for, in `id` ascending order,
      // so the facts this posting validates are the ones committed at lock time and an
      // edit of the product (which takes its row `update`) either waits for this posting
      // or is what this posting reads. Two postings never wait for each other on these
      // rows, so the order is only there to keep a cycle out against the catalog.
      const productIds = [
        ...new Set(
          input.lines.map((line) =>
            assertRequiredId(
              line.productId,
              INVENTORY_VALIDATION_MESSAGES.documentLineProductRequired,
              'productId',
            ),
          ),
        ),
      ].sort();
      const factsOfProduct = new Map<string, StockFacts>();
      for (const productId of productIds) {
        const facts = await this.deps.stockFacts.find({
          businessId: actor.businessId,
          productId,
          variantId: null,
          lock: 'share',
        });
        if (facts === undefined) {
          throw new UnknownProductError();
        }
        factsOfProduct.set(productId, facts);
      }

      // The facts of the product of every line, as the domain takes them (S18). The
      // domain receives plain data and never imports the catalog module.
      const resolved: ResolvedDocumentLine[] = [];
      for (const line of input.lines) {
        const productId = assertRequiredId(
          line.productId,
          INVENTORY_VALIDATION_MESSAGES.documentLineProductRequired,
          'productId',
        );
        const variantId = line.variantId ?? null;
        const facts = factsOfProduct.get(productId);
        if (facts === undefined) {
          throw new Error(`Las existencias del producto ${productId} no se leyeron bajo bloqueo.`);
        }
        // A variant id that is no row of the business is a 404; one that belongs to
        // another product is the 400 the domain refuses. Only a refusal needs the
        // second read, and it takes the same share lock.
        if (variantId !== null && !facts.variantIds.includes(variantId)) {
          const named = await this.deps.stockFacts.find({
            businessId: actor.businessId,
            productId,
            variantId,
            lock: 'share',
          });
          if (named === undefined || named.variant === null) {
            throw new UnknownVariantError();
          }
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
      const balances = new Map<string, StockBalance>();
      for (const key of keys) {
        const balance = await this.deps.balances.lockOrCreate({
          businessId: actor.businessId,
          warehouseId: key.warehouseId,
          productId: key.productId,
          variantId: key.variantId,
        });
        balances.set(keyOf(key), balance);
      }

      // S23: the setting is read at posting time with a plain statement, not under a
      // lock, so an owner change committed while this posting is still planning does
      // not serialise against it: it takes effect for the postings that start after it
      // commits. Nothing is lost either way — balances and layers stay consistent, only
      // whether this posting accepts the uncovered remainder depends on the value read
      // here.
      const allowNegativeStock = exit
        ? ((await this.deps.settings.find(actor.businessId))?.allowNegativeStock ?? false)
        : false;

      // S19, S20, S23: an exit plans every consumption before writing anything, so an
      // insufficient stock refuses the whole posting with nothing stored — no counter
      // advanced, no layer touched, no kardex row, no balance moved.
      const plans = exit
        ? await this.planExit({
            businessId: actor.businessId,
            warehouseId: warehouse.id,
            lines,
            keys,
            balances,
            allowNegativeStock,
          })
        : [];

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

      // S19: one cost bucket per currency; the response never adds two of them.
      const totals = new Map<string, Decimal>();

      if (exit) {
        for (const plan of plans) {
          await this.postExitPlan({
            plan,
            businessId: actor.businessId,
            documentId: document.id,
            actorUserId: actor.id,
            occurredAt: now,
            totals,
          });
        }
      } else {
        for (const [index, line] of lines.entries()) {
          if (line.unitCost === null || line.currency === null) {
            // `assertDocumentLines` refuses this for an entry; the guard keeps the
            // types honest instead of asserting twice.
            throw new InventoryValidationError(
              INVENTORY_ERROR_MESSAGES.missingUnitCost,
              'unitCost',
            );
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
            quantity: signedQuantity(sign, line.quantity),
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
            throw new Error(
              'La clave de existencias de la línea no se bloqueó antes de escribirla.',
            );
          }
          await this.deps.balances.add({
            id: balance.id,
            quantity: signedQuantity(sign, line.quantity),
            updatedAt: now,
          });
          addCost(
            totals,
            line.currency,
            new DECIMAL(line.quantity).times(new DECIMAL(line.unitCost)),
          );
        }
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
        costs: costSummaries(totals),
      });
    });
  }

  /**
   * Plans the FIFO consumption of an exit under the balance locks (S19, S20, S23).
   *
   * Each line reads the open layers of its key `FOR UPDATE` in FIFO order and asks the
   * domain's `consumeLayers` what it takes from each one. The plan runs for every key
   * **before** the first write, which is what makes an insufficient stock a refusal
   * that changes nothing at all: no counter advanced, no layer touched, no kardex row
   * and no document.
   *
   * With negative stock off, the exit is refused when the balance would go below zero —
   * not only when the layers run out. A key can hold fewer layers than its balance after
   * an uncovered exit of an enabled period, and the balance is the cache S18 defines, so
   * the rule S20 states ("the balance never goes negative") is checked on it.
   */
  private async planExit(input: {
    readonly businessId: string;
    readonly warehouseId: string;
    readonly lines: readonly StockableLine[];
    readonly keys: readonly StockLockKey[];
    readonly balances: ReadonlyMap<string, StockBalance>;
    readonly allowNegativeStock: boolean;
  }): Promise<readonly ExitPlan[]> {
    const lineNumberOf = new Map(
      input.lines.map((line, index) => [`${line.productId}|${line.variantId ?? ''}`, index + 1]),
    );
    const plans: ExitPlan[] = [];

    // The keys arrive in the lock order of the domain, so the layers of two lines are
    // read in that same order and opposite-order requests cannot deadlock (S20). Each
    // key reads its layers oldest first, which with that key order is the one layer
    // order the reversal takes a document's layers in.
    for (const key of input.keys) {
      const balance = input.balances.get(keyOf(key));
      const lineNumber = lineNumberOf.get(`${key.productId}|${key.variantId ?? ''}`);
      const line = lineNumber === undefined ? undefined : input.lines[lineNumber - 1];
      if (balance === undefined || lineNumber === undefined || line === undefined) {
        throw new Error('La clave de existencias de la línea no se bloqueó antes de planearla.');
      }

      const stockKey = {
        businessId: input.businessId,
        warehouseId: key.warehouseId,
        productId: key.productId,
        variantId: key.variantId,
      };
      const open = await this.deps.layers.lockOpenByKey(stockKey);
      // S23: the latest layer of the key values the uncovered part, even at zero.
      const latest = await this.deps.layers.findLatestByKey(stockKey);
      const layers = new Map<string, StockLayerRow>();
      for (const layer of open) {
        layers.set(layer.id, layer);
      }
      if (latest !== undefined) {
        layers.set(latest.id, layers.get(latest.id) ?? latest);
      }
      const ordered = [...layers.values()].map((layer) => ({
        id: layer.id,
        receivedAt: layer.receivedAt.toISOString(),
        quantityRemaining: layer.quantityRemaining,
        unitCost: layer.unitCost,
        currency: layer.currency,
      }));
      const consumption = consumeLayers(ordered, line.quantity);

      // S20, S23: the balance may go below zero only when the owner allowed it.
      if (
        !input.allowNegativeStock &&
        new DECIMAL(balance.quantity).minus(new DECIMAL(line.quantity)).isNegative()
      ) {
        throw new InsufficientStockError();
      }

      plans.push({
        key,
        lineNumber,
        line,
        balance,
        consumption,
        remainders: new Map(
          [...layers.values()].map((layer) => [layer.id, layer.quantityRemaining]),
        ),
      });
    }

    return plans;
  }

  /** Writes one planned exit: the remainders, one kardex row per layer and the balance. */
  private async postExitPlan(input: {
    readonly plan: ExitPlan;
    readonly businessId: string;
    readonly documentId: string;
    readonly actorUserId: string;
    readonly occurredAt: Date;
    readonly totals: Map<string, Decimal>;
  }): Promise<void> {
    const { plan, businessId, documentId, actorUserId, occurredAt, totals } = input;

    for (const consumption of plan.consumption.consumptions) {
      const remaining = plan.remainders.get(consumption.layerId);
      if (remaining === undefined) {
        throw new Error('La capa que la salida consume no se leyó bajo el bloqueo.');
      }
      await this.deps.layers.setRemaining({
        id: consumption.layerId,
        businessId,
        quantityRemaining: reducedRemaining(remaining, consumption.quantity),
      });
      // S19: one kardex row per consumed layer, with the cost of that layer and its
      // currency, and the negative sign of an exit (S18, S21).
      await this.deps.kardex.append({
        businessId,
        warehouseId: plan.key.warehouseId,
        productId: plan.key.productId,
        variantId: plan.key.variantId,
        documentId,
        lineNumber: plan.lineNumber,
        layerId: consumption.layerId,
        uncovered: false,
        quantity: signedQuantity(-1, consumption.quantity),
        unitCost: consumption.unitCost,
        currency: consumption.currency,
        actorUserId,
        occurredAt,
      });
      addCost(
        totals,
        consumption.currency,
        new DECIMAL(consumption.quantity).times(new DECIMAL(consumption.unitCost)),
      );
    }

    if (new DECIMAL(plan.consumption.uncoveredQuantity).gt(0)) {
      // S23: the part no layer covered is one extra row, flagged for reconciliation
      // and valued at the most recent layer of the key — or at zero in the default
      // currency when the key never had one.
      const currency = plan.consumption.uncoveredCurrency ?? DEFAULT_COST_CURRENCY;
      await this.deps.kardex.append({
        businessId,
        warehouseId: plan.key.warehouseId,
        productId: plan.key.productId,
        variantId: plan.key.variantId,
        documentId,
        lineNumber: plan.lineNumber,
        layerId: null,
        uncovered: true,
        quantity: signedQuantity(-1, plan.consumption.uncoveredQuantity),
        unitCost: plan.consumption.uncoveredUnitCost,
        currency,
        actorUserId,
        occurredAt,
      });
      addCost(
        totals,
        currency,
        new DECIMAL(plan.consumption.uncoveredQuantity).times(
          new DECIMAL(plan.consumption.uncoveredUnitCost),
        ),
      );
    }

    // S18: the cached balance is the sum of the kardex rows, moved under its lock.
    await this.deps.balances.add({
      id: plan.balance.id,
      quantity: signedQuantity(-1, plan.line.quantity),
      updatedAt: occurredAt,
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
