import { Body, Controller, Get, HttpCode, Inject, Param, Put, Req } from '@nestjs/common';
import type { ComboResponse } from '@mipyme-os/contracts';
import type { IdentityRequest } from '../../identity';
import type { ComboService } from '../application/combo.service';
import { COMBO_SERVICE } from '../application/combo.service';
import { parseReplaceComboComponentsRequest } from './catalog.dto';
import { throwCatalogError } from './catalog-http-errors';
import { productIdOf } from './catalog.ids';
import { RequirePermission } from './catalog-permission-route';
import { sessionOf } from './catalog-session';

/**
 * The component list of a combo (S32, S33).
 *
 * The list lives under its product because it belongs to it: a combo is a list of
 * components and nothing else. The two routes are the whole surface — the list is
 * read as one thing and **replaced as one thing**, so there is no route that adds
 * or removes a single component; adding one is sending the list with it.
 *
 * Reading needs `viewCatalog` and replacing needs `manageCatalog` (S33). A product
 * of another business answers the `404` the path helper produces, and a product
 * that is not a combo answers the `409` of the contract instead of an empty list,
 * because the kind of a product is chosen at creation (S14).
 */
@Controller('catalog/products/:productId/combo')
export class ProductComboController {
  constructor(@Inject(COMBO_SERVICE) private readonly combos: ComboService) {}

  @Get()
  @RequirePermission('viewCatalog')
  async get(
    @Param('productId') rawProductId: string,
    @Req() request: IdentityRequest,
  ): Promise<ComboResponse> {
    const productId = productIdOf(rawProductId);
    try {
      return { combo: await this.combos.get(sessionOf(request), productId) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Put()
  @HttpCode(200)
  @RequirePermission('manageCatalog')
  async replace(
    @Param('productId') rawProductId: string,
    @Body() body: unknown,
    @Req() request: IdentityRequest,
  ): Promise<ComboResponse> {
    const productId = productIdOf(rawProductId);
    const input = parseReplaceComboComponentsRequest(body);
    try {
      return { combo: await this.combos.replace(sessionOf(request), productId, input) };
    } catch (error) {
      throwCatalogError(error);
    }
  }
}
