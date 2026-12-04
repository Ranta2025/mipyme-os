import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Req } from '@nestjs/common';
import type { VariantListResponse, VariantResponse } from '@mipyme-os/contracts';
import type { IdentityRequest } from '../../identity';
import type { VariantService } from '../application/variant.service';
import { VARIANT_SERVICE } from '../application/variant.service';
import { parseCreateVariantRequest, parseUpdateVariantRequest } from './catalog.dto';
import { throwCatalogError } from './catalog-http-errors';
import { productIdOf, variantIdOf } from './catalog.ids';
import { RequirePermission } from './catalog-permission-route';
import { sessionOf } from './catalog-session';

/**
 * The variants of a product (S30).
 *
 * The list and the create live under the product because a variant belongs to one
 * product: the panel shows them on the product form. Only a stockable product can
 * have variants, and the use case refuses the create with the `400` of S30; a
 * product without variants simply lists none.
 *
 * Reading needs `viewCatalog` and every write `manageCatalog`, and a variant is
 * never deleted: it is deactivated and reactivated (S30).
 */
@Controller('catalog/products/:productId/variants')
export class ProductVariantsController {
  constructor(@Inject(VARIANT_SERVICE) private readonly variants: VariantService) {}

  @Get()
  @RequirePermission('viewCatalog')
  async list(
    @Param('productId') rawProductId: string,
    @Req() request: IdentityRequest,
  ): Promise<VariantListResponse> {
    const productId = productIdOf(rawProductId);
    try {
      return { variants: await this.variants.list(sessionOf(request), productId) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Post()
  @RequirePermission('manageCatalog')
  async create(
    @Param('productId') rawProductId: string,
    @Body() body: unknown,
    @Req() request: IdentityRequest,
  ): Promise<VariantResponse> {
    const productId = productIdOf(rawProductId);
    const input = parseCreateVariantRequest(body);
    try {
      return { variant: await this.variants.create(sessionOf(request), productId, input) };
    } catch (error) {
      throwCatalogError(error);
    }
  }
}

/**
 * One variant by its id (S30): the read, the edit and the two state actions.
 *
 * The path is not under its product because the id already identifies the row and
 * the variant cannot move to another product; the use case still scopes every
 * statement by the session's business, so a variant of another business answers
 * the same `404` as one that never existed (S7, S33).
 */
@Controller('catalog/variants')
export class VariantsController {
  constructor(@Inject(VARIANT_SERVICE) private readonly variants: VariantService) {}

  @Get(':variantId')
  @RequirePermission('viewCatalog')
  async get(
    @Param('variantId') rawVariantId: string,
    @Req() request: IdentityRequest,
  ): Promise<VariantResponse> {
    const variantId = variantIdOf(rawVariantId);
    try {
      return { variant: await this.variants.get(sessionOf(request), variantId) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Patch(':variantId')
  @HttpCode(200)
  @RequirePermission('manageCatalog')
  async update(
    @Param('variantId') rawVariantId: string,
    @Body() body: unknown,
    @Req() request: IdentityRequest,
  ): Promise<VariantResponse> {
    const variantId = variantIdOf(rawVariantId);
    const input = parseUpdateVariantRequest(body);
    try {
      return { variant: await this.variants.update(sessionOf(request), variantId, input) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Post(':variantId/deactivate')
  @HttpCode(200)
  @RequirePermission('manageCatalog')
  async deactivate(
    @Param('variantId') rawVariantId: string,
    @Req() request: IdentityRequest,
  ): Promise<VariantResponse> {
    const variantId = variantIdOf(rawVariantId);
    try {
      return { variant: await this.variants.deactivate(sessionOf(request), variantId) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Post(':variantId/reactivate')
  @HttpCode(200)
  @RequirePermission('manageCatalog')
  async reactivate(
    @Param('variantId') rawVariantId: string,
    @Req() request: IdentityRequest,
  ): Promise<VariantResponse> {
    const variantId = variantIdOf(rawVariantId);
    try {
      return { variant: await this.variants.reactivate(sessionOf(request), variantId) };
    } catch (error) {
      throwCatalogError(error);
    }
  }
}
