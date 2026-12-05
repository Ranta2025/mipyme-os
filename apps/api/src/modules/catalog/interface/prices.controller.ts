import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import type {
  PriceListPricesResponse,
  PriceResolutionResponse,
  PriceResponse,
} from '@mipyme-os/contracts';
import type { IdentityRequest } from '../../identity';
import type { PriceService } from '../application/price.service';
import { PRICE_SERVICE } from '../application/price.service';
import type { PriceResolutionService } from '../application/price-resolution.service';
import { PRICE_RESOLUTION_SERVICE } from '../application/price-resolution.service';
import { toPriceSummary } from '../application/catalog-views';
import {
  parseCreatePriceRequest,
  parseEndPriceRequest,
  parsePriceListQuery,
  parsePriceResolutionQuery,
} from './catalog.dto';
import { throwCatalogError } from './catalog-http-errors';
import { priceIdOf } from './catalog.ids';
import { RequirePermission } from './catalog-permission-route';
import { sessionOf } from './catalog-session';

/**
 * The history of prices (S36, S37, S38).
 *
 * Reading needs `viewCatalog` — a cashier resolves the price of a sale — and every
 * write needs `managePrices`, which only the owner carries (S39).
 *
 * **The static `resolve` route is declared before `:priceId`** so the router reads
 * it as the resolution and not as the id of a price called "resolve". It answers
 * `price: null` when nothing applies, including an inactive list, product or
 * variant (S38), which is why it is not a `404`.
 *
 * A price is never updated in place: `POST /prices` closes the open price of the
 * same key and inserts the new one, and `POST /prices/:priceId/end` closes one at an
 * instant that is not in the past.
 */
@Controller('catalog/prices')
export class PricesController {
  constructor(
    @Inject(PRICE_SERVICE) private readonly prices: PriceService,
    @Inject(PRICE_RESOLUTION_SERVICE) private readonly resolution: PriceResolutionService,
  ) {}

  @Get()
  @RequirePermission('viewCatalog')
  async list(
    @Query() query: unknown,
    @Req() request: IdentityRequest,
  ): Promise<PriceListPricesResponse> {
    const filter = parsePriceListQuery(query);
    try {
      return { prices: await this.prices.list(sessionOf(request), filter) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  /** S38: the price of a sale at an instant. Static path, declared before `:priceId`. */
  @Get('resolve')
  @RequirePermission('viewCatalog')
  async resolve(
    @Query() query: unknown,
    @Req() request: IdentityRequest,
  ): Promise<PriceResolutionResponse> {
    const values = parsePriceResolutionQuery(query);
    const session = sessionOf(request);
    try {
      const price = await this.resolution.resolveInUnit({
        businessId: session.businessId,
        productId: values.productId,
        variantId: values.variantId ?? null,
        unitId: values.unitId,
        currency: values.currency,
        ...(values.at === undefined ? {} : { at: new Date(values.at) }),
        priceListId: values.priceListId ?? null,
      });
      return { price: price === null ? null : toPriceSummary(price) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Get(':priceId')
  @RequirePermission('viewCatalog')
  async get(
    @Param('priceId') rawPriceId: string,
    @Req() request: IdentityRequest,
  ): Promise<PriceResponse> {
    const priceId = priceIdOf(rawPriceId);
    try {
      return { price: await this.prices.get(sessionOf(request), priceId) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Post()
  @RequirePermission('managePrices')
  async set(@Body() body: unknown, @Req() request: IdentityRequest): Promise<PriceResponse> {
    const input = parseCreatePriceRequest(body);
    try {
      return { price: await this.prices.set(sessionOf(request), input) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Post(':priceId/end')
  @HttpCode(200)
  @RequirePermission('managePrices')
  async end(
    @Param('priceId') rawPriceId: string,
    @Body() body: unknown,
    @Req() request: IdentityRequest,
  ): Promise<PriceResponse> {
    const priceId = priceIdOf(rawPriceId);
    const input = parseEndPriceRequest(body);
    try {
      return { price: await this.prices.end(sessionOf(request), priceId, input) };
    } catch (error) {
      throwCatalogError(error);
    }
  }
}
