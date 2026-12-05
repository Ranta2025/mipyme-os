import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Req } from '@nestjs/common';
import type { PriceListListResponse, PriceListResponse } from '@mipyme-os/contracts';
import type { IdentityRequest } from '../../identity';
import type { PriceListService } from '../application/price-list.service';
import { PRICE_LIST_SERVICE } from '../application/price-list.service';
import { parseCreatePriceListRequest, parseRenamePriceListRequest } from './catalog.dto';
import { throwCatalogError } from './catalog-http-errors';
import { priceListIdOf } from './catalog.ids';
import { RequirePermission } from './catalog-permission-route';
import { sessionOf } from './catalog-session';

/**
 * The price lists of the session's business (S35).
 *
 * Reading needs `viewCatalog` — a sale has to know the lists a price hangs from —
 * and every write needs `managePrices`, which only the owner carries (S39): an
 * `admin` may create the product and gets the `403` of the contract here.
 *
 * A list is never deleted: it is deactivated and reactivated, `make-default` moves
 * the default flag in one transaction, and the default list cannot be deactivated.
 * The actions are `POST` on their own path because each one is a state transition
 * with its own refusal, not a field of the list that the client writes.
 */
@Controller('catalog/price-lists')
export class PriceListsController {
  constructor(@Inject(PRICE_LIST_SERVICE) private readonly priceLists: PriceListService) {}

  @Get()
  @RequirePermission('viewCatalog')
  async list(@Req() request: IdentityRequest): Promise<PriceListListResponse> {
    try {
      return { priceLists: await this.priceLists.list(sessionOf(request)) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Post()
  @RequirePermission('managePrices')
  async create(@Body() body: unknown, @Req() request: IdentityRequest): Promise<PriceListResponse> {
    const input = parseCreatePriceListRequest(body);
    try {
      return { priceList: await this.priceLists.create(sessionOf(request), input) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Get(':priceListId')
  @RequirePermission('viewCatalog')
  async get(
    @Param('priceListId') rawPriceListId: string,
    @Req() request: IdentityRequest,
  ): Promise<PriceListResponse> {
    const priceListId = priceListIdOf(rawPriceListId);
    try {
      return { priceList: await this.priceLists.get(sessionOf(request), priceListId) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Patch(':priceListId')
  @HttpCode(200)
  @RequirePermission('managePrices')
  async rename(
    @Param('priceListId') rawPriceListId: string,
    @Body() body: unknown,
    @Req() request: IdentityRequest,
  ): Promise<PriceListResponse> {
    const priceListId = priceListIdOf(rawPriceListId);
    const input = parseRenamePriceListRequest(body);
    try {
      return { priceList: await this.priceLists.rename(sessionOf(request), priceListId, input) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Post(':priceListId/default')
  @HttpCode(200)
  @RequirePermission('managePrices')
  async makeDefault(
    @Param('priceListId') rawPriceListId: string,
    @Req() request: IdentityRequest,
  ): Promise<PriceListResponse> {
    const priceListId = priceListIdOf(rawPriceListId);
    try {
      return { priceList: await this.priceLists.makeDefault(sessionOf(request), priceListId) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Post(':priceListId/deactivate')
  @HttpCode(200)
  @RequirePermission('managePrices')
  async deactivate(
    @Param('priceListId') rawPriceListId: string,
    @Req() request: IdentityRequest,
  ): Promise<PriceListResponse> {
    const priceListId = priceListIdOf(rawPriceListId);
    try {
      return { priceList: await this.priceLists.deactivate(sessionOf(request), priceListId) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Post(':priceListId/reactivate')
  @HttpCode(200)
  @RequirePermission('managePrices')
  async reactivate(
    @Param('priceListId') rawPriceListId: string,
    @Req() request: IdentityRequest,
  ): Promise<PriceListResponse> {
    const priceListId = priceListIdOf(rawPriceListId);
    try {
      return { priceList: await this.priceLists.reactivate(sessionOf(request), priceListId) };
    } catch (error) {
      throwCatalogError(error);
    }
  }
}
