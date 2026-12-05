import type {
  KardexListResponse,
  StockBalanceListResponse,
  StockLayerListResponse,
} from '@mipyme-os/contracts';
import type { UnitOfWork } from '../../../kernel/unit-of-work';
import type { InventoryActorRepository } from './ports/inventory-actor.repository';
import type { KardexRepository } from './ports/kardex.repository';
import type { StockBalanceRepository } from './ports/stock-balance.repository';
import type { StockLayerRepository } from './ports/stock-layer.repository';
import type { InventorySession } from './inventory-actor';
import { requireInventoryViewer } from './inventory-actor';
import { toKardexEntry, toStockBalanceSummary, toStockLayerSummary } from './inventory-views';
import type { KardexCursor } from '../domain/kardex-cursor';
import { encodeKardexCursor } from '../domain/kardex-cursor';
import type { StockKeyQuery } from '@mipyme-os/contracts';

/**
 * The stock reads of S18 and S19: the balances, the kardex and the FIFO layers.
 *
 * Every one of them needs `viewInventory`, which **every role carries** — a cashier
 * looks the stock up to sell it — and none of them writes anything, so the unit of
 * work opens no lock and the answer is the transaction's own snapshot.
 *
 * The three reads are bounded and ordered, so a screen can page them and a proxy
 * cannot ask for the whole history:
 *
 * - **balances**: one row per (warehouse, product, variant), filtered by the stock key
 *   and ordered by that same key, capped at the contract's page maximum.
 * - **kardex**: newest first (`occurred_at`, then `id`), filtered by the stock key or by
 *   one document, with an opaque keyset cursor. Newest first is what a screen shows:
 *   the last movement of a product is the interesting one.
 * - **layers**: oldest first (`received_at`, then `id`), which is the FIFO order of
 *   S19, and only the layers with something left; a layer at zero stays for history
 *   and leaves this read.
 */
export const STOCK_READ_SERVICE = Symbol('StockReadService');

export interface StockReadServiceDependencies {
  readonly unitOfWork: UnitOfWork;
  readonly actors: InventoryActorRepository;
  readonly balances: StockBalanceRepository;
  readonly kardex: KardexRepository;
  readonly layers: StockLayerRepository;
}

export interface StockReadQuery extends StockKeyQuery {
  readonly limit: number;
}

export interface KardexReadQuery extends StockReadQuery {
  readonly documentId?: string | null;
  readonly cursor?: KardexCursor;
}

export class StockReadService {
  constructor(private readonly deps: StockReadServiceDependencies) {}

  /** `GET /inventory/balances` (S18). */
  async balances(
    session: InventorySession,
    query: StockReadQuery,
  ): Promise<StockBalanceListResponse> {
    return await this.deps.unitOfWork.run(async () => {
      const actor = await requireInventoryViewer(this.deps.actors, session);
      const page = await this.deps.balances.list(actor.businessId, {
        warehouseId: query.warehouseId ?? null,
        productId: query.productId ?? null,
        variantId: query.variantId ?? null,
        limit: query.limit,
      });
      return { balances: page.balances.map(toStockBalanceSummary) };
    });
  }

  /** `GET /inventory/kardex` (S18): newest first, bounded keyset page. */
  async kardex(session: InventorySession, query: KardexReadQuery): Promise<KardexListResponse> {
    return await this.deps.unitOfWork.run(async () => {
      const actor = await requireInventoryViewer(this.deps.actors, session);
      const page = await this.deps.kardex.list(actor.businessId, {
        warehouseId: query.warehouseId ?? null,
        productId: query.productId ?? null,
        variantId: query.variantId ?? null,
        documentId: query.documentId ?? null,
        limit: query.limit,
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      });
      return {
        entries: page.entries.map(toKardexEntry),
        nextCursor: page.nextCursor === null ? null : encodeKardexCursor(page.nextCursor),
      };
    });
  }

  /** `GET /inventory/layers` (S19): the layers with something left, oldest first. */
  async layers(session: InventorySession, query: StockReadQuery): Promise<StockLayerListResponse> {
    return await this.deps.unitOfWork.run(async () => {
      const actor = await requireInventoryViewer(this.deps.actors, session);
      const layers = await this.deps.layers.list(actor.businessId, {
        warehouseId: query.warehouseId ?? null,
        productId: query.productId ?? null,
        variantId: query.variantId ?? null,
      });
      return { layers: layers.map(toStockLayerSummary) };
    });
  }
}
