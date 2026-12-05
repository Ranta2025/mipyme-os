import { Controller, Get, Inject, Query, Req } from '@nestjs/common';
import type {
  KardexListResponse,
  StockBalanceListResponse,
  StockLayerListResponse,
} from '@mipyme-os/contracts';
import type { IdentityRequest } from '../../identity';
import type { StockReadService } from '../application/stock-read.service';
import { STOCK_READ_SERVICE } from '../application/stock-read.service';
import { parseKardexQuery, parseStockBalanceQuery, parseStockLayerQuery } from './inventory.dto';
import { throwInventoryError } from './inventory-http-errors';
import { RequirePermission } from './inventory-permission-route';
import { sessionOf } from './inventory-session';

/**
 * The stock reads of a business (S18, S19): balances, kardex and FIFO layers.
 *
 * All three need `viewInventory`, which every role carries (S24). They are reads, so no
 * route here writes anything, and each one is bounded and ordered by the use case.
 */
@Controller('inventory')
export class StockReadsController {
  constructor(@Inject(STOCK_READ_SERVICE) private readonly reads: StockReadService) {}

  @Get('balances')
  @RequirePermission('viewInventory')
  async balances(
    @Query() query: unknown,
    @Req() request: IdentityRequest,
  ): Promise<StockBalanceListResponse> {
    const parsed = parseStockBalanceQuery(query);
    try {
      return await this.reads.balances(sessionOf(request), parsed);
    } catch (error) {
      throwInventoryError(error);
    }
  }

  @Get('kardex')
  @RequirePermission('viewInventory')
  async kardex(
    @Query() query: unknown,
    @Req() request: IdentityRequest,
  ): Promise<KardexListResponse> {
    const parsed = parseKardexQuery(query);
    try {
      return await this.reads.kardex(sessionOf(request), parsed);
    } catch (error) {
      throwInventoryError(error);
    }
  }

  @Get('layers')
  @RequirePermission('viewInventory')
  async layers(
    @Query() query: unknown,
    @Req() request: IdentityRequest,
  ): Promise<StockLayerListResponse> {
    const parsed = parseStockLayerQuery(query);
    try {
      return await this.reads.layers(sessionOf(request), parsed);
    } catch (error) {
      throwInventoryError(error);
    }
  }
}
