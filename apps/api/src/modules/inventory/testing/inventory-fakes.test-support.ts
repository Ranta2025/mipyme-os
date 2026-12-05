import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import type {
  InventoryDocumentType,
  InventorySettingsSummary,
  StockKeyQuery,
  UserRole,
} from '@mipyme-os/contracts';
import { INVENTORY_ERROR_MESSAGES } from '@mipyme-os/contracts';
import { UnitOfWork } from '../../../kernel/unit-of-work';
import type {
  InventoryActor,
  InventoryActorRepository,
} from '../application/ports/inventory-actor.repository';
import type {
  InventoryAuditRepository,
  NewInventoryAuditEntry,
} from '../application/ports/inventory-audit.repository';
import type { BranchReference, BranchRepository } from '../application/ports/branch.repository';
import type {
  KardexPage,
  KardexQueryInput,
  KardexRepository,
  KardexRow,
  NewKardexEntry,
} from '../application/ports/kardex.repository';
import type {
  StockDocumentCostRow,
  InventoryDocumentRepository,
  NewStockDocument,
  NewStockDocumentLine,
  StockDocumentDetailRow,
  StockDocumentPage,
  StockDocumentQuery,
  StockDocumentRow,
} from '../application/ports/inventory-document.repository';
import type {
  InventorySettings,
  InventorySettingsChange,
  InventorySettingsRepository,
} from '../application/ports/inventory-settings.repository';
import type { NewOutboxEvent, OutboxRepository } from '../application/ports/outbox.repository';
import type {
  StockBalance,
  StockBalanceChange,
  StockBalancePage,
  StockBalanceRepository,
  StockKey,
} from '../application/ports/stock-balance.repository';
import type {
  NewStockLayer,
  StockLayerEdit,
  StockLayerRepository,
  StockLayerRow,
} from '../application/ports/stock-layer.repository';
import type {
  StockFacts,
  StockFactsInput,
  StockFactsReader,
} from '../application/ports/stock-facts.reader';
import type {
  NewWarehouse,
  Warehouse,
  WarehouseActiveChange,
  WarehouseDefaultChange,
  WarehouseEdit,
  WarehouseRepository,
} from '../application/ports/warehouse.repository';
import type { Clock } from '../domain/ports/clock.port';
import { compareStockLayers } from '../domain/lock-order';
import {
  DuplicateWarehouseNameError,
  DocumentAlreadyReversedError,
} from '../domain/inventory-errors';

/**
 * In-memory adapters for the inventory use case tests: no Nest container, no
 * PostgreSQL, no Docker.
 *
 * They enforce the same rules the database enforces — one name per branch ignoring case,
 * one default warehouse per business, one number per (business, type), the key of a
 * balance and the single-default index — so a use case test that passes here is not
 * passing because the fake forgot a rule. The fake unit of work snapshots the store, so a
 * test can assert that a rejected request leaves no row behind, exactly like the
 * PostgreSQL adapter rolls it back.
 *
 * The real adapters are proven separately by the integration suite; these fakes only prove
 * the use case rules.
 */

/** A counter of documents: one row per (business, type), as the table holds it. */
interface Counter {
  readonly businessId: string;
  readonly type: InventoryDocumentType;
  lastNumber: number;
}

/** A row whose fields the fake may move, as a database row is moved by an UPDATE. */
type Mutable<Row> = { -readonly [Key in keyof Row]: Row[Key] };

/** Whether one stored layer belongs to the stock key, like the unique index folds it. */
function matchesKey(layer: StockLayerRow, key: StockKey): boolean {
  return (
    layer.businessId === key.businessId &&
    layer.warehouseId === key.warehouseId &&
    layer.productId === key.productId &&
    layer.variantId === key.variantId
  );
}

export class FakeInventoryStore {
  /**
   * The locks and reads the posting takes, in the order it takes them.
   *
   * It lives outside `snapshot()` on purpose: a rolled-back posting still took its
   * locks in that order, and the tests that check the fixed order of S20 and S23 read
   * the log of the attempt, not of the commit.
   */
  readonly calls: string[] = [];
  actors: InventoryActor[] = [];
  branches: BranchReference[] = [];
  warehouses: Mutable<Warehouse>[] = [];
  balances: Mutable<StockBalance>[] = [];
  layers: Mutable<StockLayerRow>[] = [];
  kardex: KardexRow[] = [];
  documents: StockDocumentRow[] = [];
  lines: (NewStockDocumentLine & { readonly id: string })[] = [];
  counters: Counter[] = [];
  settings: Mutable<InventorySettings>[] = [];
  audit: NewInventoryAuditEntry[] = [];
  outbox: NewOutboxEvent[] = [];
  facts: StockFacts[] = [];

  snapshot(): {
    actors: InventoryActor[];
    branches: BranchReference[];
    warehouses: Mutable<Warehouse>[];
    balances: Mutable<StockBalance>[];
    layers: Mutable<StockLayerRow>[];
    kardex: KardexRow[];
    documents: StockDocumentRow[];
    lines: (NewStockDocumentLine & { readonly id: string })[];
    counters: Counter[];
    settings: Mutable<InventorySettings>[];
    audit: NewInventoryAuditEntry[];
    outbox: NewOutboxEvent[];
    facts: StockFacts[];
  } {
    return structuredClone({
      actors: this.actors,
      branches: this.branches,
      warehouses: this.warehouses,
      balances: this.balances,
      layers: this.layers,
      kardex: this.kardex,
      documents: this.documents,
      lines: this.lines,
      counters: this.counters,
      settings: this.settings,
      audit: this.audit,
      outbox: this.outbox,
      facts: this.facts,
    });
  }

  restore(snapshot: ReturnType<FakeInventoryStore['snapshot']>): void {
    this.actors = snapshot.actors;
    this.branches = snapshot.branches;
    this.warehouses = snapshot.warehouses;
    this.balances = snapshot.balances;
    this.layers = snapshot.layers;
    this.kardex = snapshot.kardex;
    this.documents = snapshot.documents;
    this.lines = snapshot.lines;
    this.counters = snapshot.counters;
    this.settings = snapshot.settings;
    this.audit = snapshot.audit;
    this.outbox = snapshot.outbox;
    this.facts = snapshot.facts;
  }

  /** The balance of one stock key, or `undefined`. */
  balanceOf(key: StockKey): StockBalance | undefined {
    return this.balances.find(
      (balance) =>
        balance.businessId === key.businessId &&
        balance.warehouseId === key.warehouseId &&
        balance.productId === key.productId &&
        balance.variantId === key.variantId,
    );
  }
}

export class FakeUnitOfWork extends UnitOfWork {
  runs = 0;
  commits = 0;
  rollbacks = 0;

  constructor(private readonly store: FakeInventoryStore) {
    super();
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    this.runs += 1;
    const snapshot = this.store.snapshot();
    try {
      const value = await work();
      this.commits += 1;
      return value;
    } catch (error) {
      this.rollbacks += 1;
      this.store.restore(snapshot);
      throw error;
    }
  }
}

export class FakeClock implements Clock {
  constructor(private current: Date = new Date('2026-12-04T10:00:00.000Z')) {}

  now(): Date {
    return new Date(this.current);
  }

  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}

export class FakeInventoryActorRepository implements InventoryActorRepository {
  readonly locked: string[] = [];

  constructor(private readonly store: FakeInventoryStore) {}

  findInBusiness(userId: string, businessId: string): Promise<InventoryActor | undefined> {
    return Promise.resolve(
      this.store.actors.find((actor) => actor.id === userId && actor.businessId === businessId),
    );
  }

  lockInBusiness(userId: string, businessId: string): Promise<InventoryActor | undefined> {
    this.locked.push(userId);
    return this.findInBusiness(userId, businessId);
  }
}

export class FakeBranchRepository implements BranchRepository {
  constructor(private readonly store: FakeInventoryStore) {}

  findInBusiness(branchId: string, businessId: string): Promise<BranchReference | undefined> {
    return Promise.resolve(
      this.store.branches.find(
        (branch) => branch.id === branchId && branch.businessId === businessId,
      ),
    );
  }
}

export class FakeInventoryAuditRepository implements InventoryAuditRepository {
  constructor(private readonly store: FakeInventoryStore) {}

  append(entry: NewInventoryAuditEntry): Promise<void> {
    this.store.audit.push(entry);
    return Promise.resolve();
  }
}

export class FakeOutboxRepository implements OutboxRepository {
  constructor(private readonly store: FakeInventoryStore) {}

  append(event: NewOutboxEvent): Promise<void> {
    this.store.outbox.push(event);
    return Promise.resolve();
  }
}

export class FakeWarehouseRepository implements WarehouseRepository {
  readonly lockedAll: string[] = [];

  constructor(private readonly store: FakeInventoryStore) {}

  list(businessId: string): Promise<readonly Warehouse[]> {
    return Promise.resolve(
      this.store.warehouses
        .filter((warehouse) => warehouse.businessId === businessId)
        .sort((left, right) =>
          `${left.branchId}|${left.name.toLowerCase()}|${left.id}`.localeCompare(
            `${right.branchId}|${right.name.toLowerCase()}|${right.id}`,
          ),
        )
        .map((warehouse) => ({ ...warehouse })),
    );
  }

  lockCreateScope(): Promise<void> {
    return Promise.resolve();
  }

  lockAllInBusiness(businessId: string): Promise<readonly Warehouse[]> {
    this.lockedAll.push(businessId);
    return Promise.resolve(
      this.store.warehouses
        .filter((warehouse) => warehouse.businessId === businessId)
        .sort((left, right) => (left.id < right.id ? -1 : 1)),
    ).then((warehouses) => warehouses.map((warehouse) => ({ ...warehouse })));
  }

  lockInBusiness(id: string, businessId: string): Promise<Warehouse | undefined> {
    this.store.calls.push('warehouse');
    const row = this.store.warehouses.find(
      (warehouse) => warehouse.id === id && warehouse.businessId === businessId,
    );
    return Promise.resolve(row === undefined ? undefined : { ...row });
  }

  findNonZeroStock(warehouseId: string, businessId: string): Promise<string> {
    const row = this.store.balances.find(
      (balance) =>
        balance.businessId === businessId &&
        balance.warehouseId === warehouseId &&
        Number(balance.quantity) !== 0,
    );
    return Promise.resolve(row?.quantity ?? '0');
  }

  create(input: NewWarehouse): Promise<Warehouse> {
    const taken = this.store.warehouses.some(
      (warehouse) =>
        warehouse.businessId === input.businessId &&
        warehouse.branchId === input.branchId &&
        warehouse.name.toLowerCase() === input.name.toLowerCase(),
    );
    if (taken) {
      throw new DuplicateWarehouseNameError();
    }
    if (input.isDefault && this.store.warehouses.some((w) => w.isDefault)) {
      throw new Error('El índice parcial del almacén predeterminado rechazó una segunda fila.');
    }
    const created: Warehouse = {
      id: randomUUID(),
      businessId: input.businessId,
      branchId: input.branchId,
      name: input.name,
      isDefault: input.isDefault,
      isActive: true,
    };
    this.store.warehouses.push(created);
    return Promise.resolve({ ...created });
  }

  rename(input: WarehouseEdit): Promise<Warehouse | undefined> {
    const taken = this.store.warehouses.some(
      (warehouse) =>
        warehouse.id !== input.id &&
        warehouse.businessId === input.businessId &&
        warehouse.name.toLowerCase() === input.name.toLowerCase(),
    );
    if (taken) {
      throw new DuplicateWarehouseNameError();
    }
    const current = this.store.warehouses.find(
      (warehouse) => warehouse.id === input.id && warehouse.businessId === input.businessId,
    );
    if (current === undefined) {
      return Promise.resolve(undefined);
    }
    current.name = input.name;
    return Promise.resolve({ ...current });
  }

  setActive(input: WarehouseActiveChange): Promise<Warehouse | undefined> {
    const current = this.store.warehouses.find(
      (warehouse) => warehouse.id === input.id && warehouse.businessId === input.businessId,
    );
    if (current === undefined) {
      return Promise.resolve(undefined);
    }
    current.isActive = input.isActive;
    return Promise.resolve({ ...current });
  }

  makeDefault(input: WarehouseDefaultChange): Promise<Warehouse | undefined> {
    const current = this.store.warehouses.find(
      (warehouse) => warehouse.id === input.id && warehouse.businessId === input.businessId,
    );
    if (current === undefined) {
      return Promise.resolve(undefined);
    }
    // Two statements, in the order of the adapter: clear the stored default, then set.
    for (const warehouse of this.store.warehouses) {
      if (warehouse.businessId === input.businessId && warehouse.id !== input.id) {
        warehouse.isDefault = false;
      }
    }
    current.isDefault = true;
    return Promise.resolve({ ...current });
  }
}

export class FakeStockBalanceRepository implements StockBalanceRepository {
  readonly locked: string[] = [];

  constructor(private readonly store: FakeInventoryStore) {}

  lockOrCreate(key: StockKey): Promise<StockBalance> {
    this.locked.push(`${key.warehouseId}|${key.productId}|${key.variantId ?? ''}`);
    this.store.calls.push(`balance:${key.productId}`);
    const existing = this.store.balanceOf(key);
    if (existing !== undefined) {
      return Promise.resolve({ ...existing });
    }
    const created: StockBalance = {
      id: randomUUID(),
      businessId: key.businessId,
      warehouseId: key.warehouseId,
      productId: key.productId,
      variantId: key.variantId,
      quantity: '0',
      updatedAt: new Date('2026-12-04T09:00:00.000Z'),
    };
    this.store.balances.push(created);
    return Promise.resolve({ ...created });
  }

  add(change: StockBalanceChange): Promise<StockBalance> {
    const current = this.store.balances.find((balance) => balance.id === change.id);
    if (current === undefined) {
      throw new Error('La fila de existencias que se iba a mover no existe.');
    }
    // Exact integer/decimal arithmetic on the string, like the `numeric` column.
    const exact = (Number(current.quantity) + Number(change.quantity)).toFixed(4);
    current.quantity = exact;
    current.updatedAt = change.updatedAt;
    return Promise.resolve({ ...current });
  }

  list(
    businessId: string,
    query: StockKeyQuery & { readonly limit: number },
  ): Promise<StockBalancePage> {
    const rows = this.store.balances
      .filter((balance) => balance.businessId === businessId)
      .filter((balance) => query.warehouseId == null || balance.warehouseId === query.warehouseId)
      .filter((balance) => query.productId == null || balance.productId === query.productId)
      .filter((balance) => query.variantId == null || balance.variantId === query.variantId)
      .sort((left, right) =>
        `${left.warehouseId}|${left.productId}|${left.variantId ?? ''}|${left.id}`.localeCompare(
          `${right.warehouseId}|${right.productId}|${right.variantId ?? ''}|${right.id}`,
        ),
      )
      .slice(0, query.limit);
    return Promise.resolve({ balances: rows.map((row) => ({ ...row })) });
  }
}

export class FakeStockLayerRepository implements StockLayerRepository {
  constructor(private readonly store: FakeInventoryStore) {}

  create(layer: NewStockLayer): Promise<StockLayerRow> {
    const created: StockLayerRow = {
      id: randomUUID(),
      businessId: layer.businessId,
      warehouseId: layer.warehouseId,
      productId: layer.productId,
      variantId: layer.variantId,
      documentId: layer.documentId,
      receivedAt: layer.receivedAt,
      quantityReceived: layer.quantityReceived,
      quantityRemaining: layer.quantityRemaining,
      unitCost: layer.unitCost,
      currency: layer.currency,
    };
    this.store.layers.push(created);
    return Promise.resolve(created);
  }

  list(businessId: string, query: StockKeyQuery): Promise<readonly StockLayerRow[]> {
    return Promise.resolve(
      this.store.layers
        .filter((layer) => layer.businessId === businessId)
        .filter((layer) => Number(layer.quantityRemaining) > 0)
        .filter((layer) => query.warehouseId == null || layer.warehouseId === query.warehouseId)
        .filter((layer) => query.productId == null || layer.productId === query.productId)
        .filter((layer) => query.variantId == null || layer.variantId === query.variantId)
        .sort((left, right) =>
          `${left.receivedAt.toISOString()}|${left.id}`.localeCompare(
            `${right.receivedAt.toISOString()}|${right.id}`,
          ),
        ),
    );
  }

  lockOpenByKey(key: StockKey): Promise<readonly StockLayerRow[]> {
    return Promise.resolve(
      this.store.layers
        .filter((layer) => matchesKey(layer, key))
        .filter((layer) => Number(layer.quantityRemaining) > 0)
        // S19, S20: the FIFO order inside the key, which is the tail of the one layer
        // lock order of `compareStockLayers`.
        .sort(compareStockLayers)
        .map((layer) => ({ ...layer })),
    );
  }

  findLatestByKey(key: StockKey): Promise<StockLayerRow | undefined> {
    const latest = this.store.layers
      .filter((layer) => matchesKey(layer, key))
      .sort((left, right) =>
        `${right.receivedAt.toISOString()}|${right.id}`.localeCompare(
          `${left.receivedAt.toISOString()}|${left.id}`,
        ),
      )[0];
    return Promise.resolve(latest === undefined ? undefined : { ...latest });
  }

  lockByDocument(documentId: string, businessId: string): Promise<readonly StockLayerRow[]> {
    return Promise.resolve(
      this.store.layers
        .filter((layer) => layer.businessId === businessId && layer.documentId === documentId)
        // S20, S21: the one layer lock order, key by key and oldest first.
        .sort(compareStockLayers)
        .map((layer) => ({ ...layer })),
    );
  }

  lockByIds(businessId: string, ids: readonly string[]): Promise<readonly StockLayerRow[]> {
    return Promise.resolve(
      this.store.layers
        .filter((layer) => layer.businessId === businessId && ids.includes(layer.id))
        // S20, S21: the very same order as `lockByDocument`.
        .sort(compareStockLayers)
        .map((layer) => ({ ...layer })),
    );
  }

  setRemaining(change: StockLayerEdit): Promise<StockLayerRow> {
    const layer = this.store.layers.find(
      (candidate) => candidate.id === change.id && candidate.businessId === change.businessId,
    );
    if (layer === undefined) {
      throw new Error('La capa que se iba a mover no existe.');
    }
    // The check constraint of `quantity_remaining`, enforced like the database does.
    if (
      new Decimal(change.quantityRemaining).isNegative() ||
      new Decimal(change.quantityRemaining).gt(new Decimal(layer.quantityReceived))
    ) {
      throw new Error('La capa quedó fuera de su rango de cantidad restante.');
    }
    layer.quantityRemaining = change.quantityRemaining;
    return Promise.resolve({ ...layer });
  }
}

export class FakeKardexRepository implements KardexRepository {
  constructor(private readonly store: FakeInventoryStore) {}

  append(entry: NewKardexEntry): Promise<void> {
    const document = this.store.documents.find((candidate) => candidate.id === entry.documentId);
    this.store.kardex.push({
      id: randomUUID(),
      warehouseId: entry.warehouseId,
      productId: entry.productId,
      variantId: entry.variantId,
      documentId: entry.documentId,
      documentType: document?.type ?? 'receipt',
      lineNumber: entry.lineNumber,
      quantity: entry.quantity,
      unitCost: entry.unitCost,
      currency: entry.currency,
      layerId: entry.layerId,
      uncovered: entry.uncovered,
      actorUserId: entry.actorUserId,
      occurredAt: entry.occurredAt,
    });
    return Promise.resolve();
  }

  list(businessId: string, query: KardexQueryInput): Promise<KardexPage> {
    const rows = this.store.kardex
      .filter((row) =>
        this.store.documents.some(
          (document) => document.id === row.documentId && document.businessId === businessId,
        ),
      )
      .filter((row) => query.warehouseId == null || row.warehouseId === query.warehouseId)
      .filter((row) => query.productId == null || row.productId === query.productId)
      .filter((row) => query.variantId == null || row.variantId === query.variantId)
      .filter((row) => query.documentId == null || row.documentId === query.documentId)
      .filter((row) => {
        if (query.cursor === undefined) {
          return true;
        }
        const instant = row.occurredAt.toISOString();
        return (
          instant < query.cursor.occurredAt ||
          (instant === query.cursor.occurredAt && row.id < query.cursor.id)
        );
      })
      .sort((left, right) =>
        `${right.occurredAt.toISOString()}|${right.id}`.localeCompare(
          `${left.occurredAt.toISOString()}|${left.id}`,
        ),
      );
    const page = rows.slice(0, query.limit);
    const last = page[page.length - 1];
    return Promise.resolve({
      entries: page,
      nextCursor:
        rows.length > query.limit && last !== undefined
          ? { occurredAt: last.occurredAt.toISOString(), id: last.id }
          : null,
    });
  }

  listByDocument(businessId: string, documentId: string): Promise<readonly KardexRow[]> {
    return Promise.resolve(
      this.store.kardex
        .filter(
          (row) =>
            row.documentId === documentId &&
            this.store.documents.some(
              (document) => document.id === row.documentId && document.businessId === businessId,
            ),
        )
        .sort((left, right) =>
          `${left.lineNumber}|${left.uncovered ? 1 : 0}|${left.id}`.localeCompare(
            `${right.lineNumber}|${right.uncovered ? 1 : 0}|${right.id}`,
          ),
        )
        .map((row) => ({ ...row })),
    );
  }
}

export class FakeInventoryDocumentRepository implements InventoryDocumentRepository {
  constructor(private readonly store: FakeInventoryStore) {}

  lockCounter(businessId: string, type: InventoryDocumentType): Promise<number> {
    this.store.calls.push('counter');
    const counter = this.store.counters.find(
      (candidate) => candidate.businessId === businessId && candidate.type === type,
    );
    if (counter === undefined) {
      this.store.counters.push({ businessId, type, lastNumber: 0 });
      return Promise.resolve(0);
    }
    return Promise.resolve(counter.lastNumber);
  }

  insertDocument(input: NewStockDocument): Promise<StockDocumentRow> {
    const counter = this.store.counters.find(
      (candidate) => candidate.businessId === input.businessId && candidate.type === input.type,
    );
    if (counter === undefined) {
      throw new Error('El contador de documentos no se bloqueó antes de insertar.');
    }
    if (input.number <= counter.lastNumber) {
      throw new Error(
        `El número ${input.number} no sigue al último del contador (${counter.lastNumber}).`,
      );
    }
    const reversesDocumentId = input.reversesDocumentId ?? null;
    if (
      reversesDocumentId !== null &&
      this.store.documents.some(
        (document) =>
          document.businessId === input.businessId &&
          document.reversesDocumentId === reversesDocumentId,
      )
    ) {
      // The partial unique index of `reverses_document_id`, enforced like the database.
      throw new DocumentAlreadyReversedError();
    }
    counter.lastNumber = input.number;
    const created: StockDocumentRow = {
      id: randomUUID(),
      businessId: input.businessId,
      type: input.type,
      number: input.number,
      warehouseId: input.warehouseId,
      reason: input.reason,
      actorUserId: input.actorUserId,
      occurredAt: input.occurredAt,
      status: 'posted',
      reversesDocumentId,
      lineCount: 0,
    };
    this.store.documents.push(created);
    return Promise.resolve(created);
  }

  insertLines(lines: readonly NewStockDocumentLine[]): Promise<void> {
    for (const line of lines) {
      const duplicate = this.store.lines.some(
        (candidate) =>
          candidate.documentId === line.documentId &&
          candidate.productId === line.productId &&
          candidate.variantId === line.variantId,
      );
      if (duplicate) {
        throw new Error('El índice de clave del documento rechazó una línea repetida.');
      }
      this.store.lines.push({ ...line, id: randomUUID() });
    }
    return Promise.resolve();
  }

  findDetail(documentId: string, businessId: string): Promise<StockDocumentDetailRow | undefined> {
    const document = this.store.documents.find(
      (candidate) => candidate.id === documentId && candidate.businessId === businessId,
    );
    if (document === undefined) {
      return Promise.resolve(undefined);
    }
    const lines = this.store.lines
      .filter((line) => line.documentId === documentId)
      .sort((left, right) => left.lineNumber - right.lineNumber)
      .map((line) => ({
        lineNumber: line.lineNumber,
        productId: line.productId,
        variantId: line.variantId,
        quantity: line.quantity,
        unitCost: line.unitCost,
        currency: line.currency,
      }));
    return Promise.resolve({
      document: { ...document, lineCount: lines.length },
      lines,
      costs: this.costsOf(documentId),
    });
  }

  /** The cost of one document per currency, like the aggregate of the adapter (S19). */
  private costsOf(documentId: string): readonly StockDocumentCostRow[] {
    const totals = new Map<string, Decimal>();
    for (const row of this.store.kardex.filter((entry) => entry.documentId === documentId)) {
      const amount = new Decimal(row.quantity).abs().times(new Decimal(row.unitCost));
      const current = totals.get(row.currency);
      totals.set(row.currency, current === undefined ? amount : current.plus(amount));
    }
    return [...totals]
      .map(([currency, amount]) => ({ currency, amount: amount.toString() }))
      .sort((left, right) => (left.currency < right.currency ? -1 : 1));
  }

  lockInBusiness(documentId: string, businessId: string): Promise<StockDocumentRow | undefined> {
    const document = this.store.documents.find(
      (candidate) => candidate.id === documentId && candidate.businessId === businessId,
    );
    return Promise.resolve(
      document === undefined
        ? undefined
        : {
            ...document,
            lineCount: this.store.lines.filter((line) => line.documentId === document.id).length,
          },
    );
  }

  findReversalOf(documentId: string, businessId: string): Promise<StockDocumentRow | undefined> {
    return Promise.resolve(
      this.store.documents.find(
        (document) =>
          document.businessId === businessId && document.reversesDocumentId === documentId,
      ),
    );
  }

  list(businessId: string, query: StockDocumentQuery): Promise<StockDocumentPage> {
    return Promise.resolve({
      documents: this.store.documents
        .filter((document) => document.businessId === businessId)
        .filter(
          (document) => query.warehouseId == null || document.warehouseId === query.warehouseId,
        )
        .filter((document) => query.type == null || document.type === query.type)
        .sort((left, right) =>
          `${right.occurredAt.toISOString()}|${right.id}`.localeCompare(
            `${left.occurredAt.toISOString()}|${left.id}`,
          ),
        )
        .slice(0, query.limit)
        .map((document) => ({
          ...document,
          lineCount: this.store.lines.filter((line) => line.documentId === document.id).length,
        })),
    });
  }
}

export class FakeInventorySettingsRepository implements InventorySettingsRepository {
  constructor(private readonly store: FakeInventoryStore) {}

  find(businessId: string): Promise<InventorySettings | undefined> {
    const row = this.store.settings.find((settings) => settings.businessId === businessId);
    return Promise.resolve(row === undefined ? undefined : { ...row });
  }

  lockOrCreate(businessId: string): Promise<InventorySettings> {
    const existing = this.store.settings.find((settings) => settings.businessId === businessId);
    if (existing !== undefined) {
      return Promise.resolve({ ...existing });
    }
    const created: InventorySettings = { businessId, allowNegativeStock: false };
    this.store.settings.push(created);
    return Promise.resolve({ ...created });
  }

  set(change: InventorySettingsChange): Promise<InventorySettings> {
    const current = this.store.settings.find(
      (settings) => settings.businessId === change.businessId,
    );
    if (current === undefined) {
      throw new Error('La fila de ajustes que se iba a cambiar no existe.');
    }
    current.allowNegativeStock = change.allowNegativeStock;
    return Promise.resolve({ ...current });
  }
}

export class FakeStockFactsReader implements StockFactsReader {
  constructor(private readonly store: FakeInventoryStore) {}

  find(input: StockFactsInput): Promise<StockFacts | undefined> {
    this.store.calls.push(`facts:${input.lock ?? 'none'}:${input.productId}`);
    const facts = this.store.facts.find((candidate) => candidate.productId === input.productId);
    if (facts === undefined) {
      return Promise.resolve(undefined);
    }
    if (input.variantId === null) {
      return Promise.resolve({ ...facts, variant: null });
    }
    // The catalog finds the variant **in the business**, whatever product it belongs
    // to: a variant of another product is a refusal of the contract, not a 404.
    const variant =
      this.store.facts
        .map((candidate) => candidate.variant)
        .find((candidate) => candidate !== null && candidate.id === input.variantId) ?? null;
    return Promise.resolve({ ...facts, variant });
  }
}

/** A settings view the tests can compare against. */
export function settingsFixture(allowNegativeStock = false): InventorySettingsSummary {
  return { allowNegativeStock };
}

export interface ActorFixture {
  readonly store: FakeInventoryStore;
  readonly businessId: string;
  readonly owner: InventoryActor;
  readonly branchId: string;
  readonly otherBusinessId: string;
  readonly otherOwner: InventoryActor;
  setRole(actorId: string, role: UserRole): void;
  setActive(actorId: string, isActive: boolean): void;
}

/** One business with an owner and a branch, and another business to try to reach. */
export function actorFixture(): ActorFixture {
  const store = new FakeInventoryStore();
  const businessId = randomUUID();
  const otherBusinessId = randomUUID();
  const owner: InventoryActor = {
    id: randomUUID(),
    businessId,
    role: 'owner',
    isActive: true,
  };
  const otherOwner: InventoryActor = {
    id: randomUUID(),
    businessId: otherBusinessId,
    role: 'owner',
    isActive: true,
  };
  const branchId = randomUUID();
  store.actors.push(owner, otherOwner);
  store.branches.push(
    { id: branchId, businessId, isActive: true },
    { id: randomUUID(), businessId: otherBusinessId, isActive: true },
  );

  return {
    store,
    businessId,
    owner,
    branchId,
    otherBusinessId,
    otherOwner,
    setRole: (actorId, role) => {
      store.actors = store.actors.map((actor) =>
        actor.id === actorId ? { ...actor, role } : actor,
      );
    },
    setActive: (actorId, isActive) => {
      store.actors = store.actors.map((actor) =>
        actor.id === actorId ? { ...actor, isActive } : actor,
      );
    },
  };
}

/** The message a rejected warehouse deactivation carries (S17). */
export const DUPLICATE_WAREHOUSE_NAME = INVENTORY_ERROR_MESSAGES.duplicateWarehouseName;
